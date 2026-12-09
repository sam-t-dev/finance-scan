import fs from "fs";
import path from "path";
import assert from "assert";

const root = path.dirname(new URL(import.meta.url).pathname);

const buildSrc = fs.readFileSync(path.join(root, "build-worker.mjs"), "utf8");
const filesBlock = buildSrc.match(/const files = \{([\s\S]*?)\};/);
assert.ok(filesBlock, "build-worker.mjs must define const files = { ... }");
const buildFiles = new Set();
for (const m of filesBlock[1].matchAll(/"([^"]+)":\s*"/g)) {
  buildFiles.add(m[1]);
}

const htmlPages = [
  "index.html",
  "about.html",
  "rules.html",
  "journal.html",
  "baskets.html",
];

function isLocalRef(ref) {
  const s = String(ref || "").trim();
  if (!s) return false;
  if (/^(https?:|\/\/|#|mailto:|javascript:)/i.test(s)) return false;
  return true;
}

function basename(ref) {
  const s = String(ref).trim().split("?")[0].split("#")[0];
  return path.basename(s);
}

const required = new Set();

for (const page of htmlPages) {
  const html = fs.readFileSync(path.join(root, page), "utf8");
  for (const m of html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) {
    if (isLocalRef(m[1])) required.add(basename(m[1]));
  }
  for (const m of html.matchAll(/<link[^>]+href=["']([^"']+)["']/gi)) {
    if (isLocalRef(m[1])) required.add(basename(m[1]));
  }

  const scriptNames = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)]
    .map((m) => m[1])
    .filter(isLocalRef)
    .map(basename);

  for (const jsName of scriptNames) {
    const jsPath = path.join(root, jsName);
    if (!fs.existsSync(jsPath)) continue;
    const js = fs.readFileSync(jsPath, "utf8");
    for (const m of js.matchAll(/assetUrl\(\s*["']([^"']+)["']\s*\)/g)) {
      required.add(basename(m[1]));
    }
    for (const m of js.matchAll(/fetch\(\s*["']([^"']+)["']/g)) {
      const target = m[1];
      if (target.startsWith("/api/") || target.startsWith("http")) continue;
      if (target.startsWith("/")) {
        required.add(basename(target));
      } else if (!target.includes("://")) {
        required.add(basename(target));
      }
    }
  }
}

const missingFiles = [...required].filter((name) => !buildFiles.has(name)).sort();
assert.equal(
  missingFiles.length,
  0,
  `build-worker.mjs files map missing assets referenced by HTML/JS: ${missingFiles.join(", ")}`,
);

const workerSrc = fs.readFileSync(path.join(root, "worker.js"), "utf8");
const routesBlock = workerSrc.match(/const ROUTES = \{([\s\S]*?)\};/);
assert.ok(routesBlock, "worker.js must define const ROUTES = { ... }");
const routeTargets = new Set();
for (const m of routesBlock[1].matchAll(/:\s*"([^"]+)"/g)) {
  routeTargets.add(m[1]);
}

const missingRoutes = [...required].filter((name) => !routeTargets.has(name)).sort();
assert.equal(
  missingRoutes.length,
  0,
  `worker.js ROUTES missing entries for assets referenced by HTML/JS: ${missingRoutes.join(", ")}`,
);

console.log(
  `build assets ok (${buildFiles.size} in files map, ${routeTargets.size} route targets, ${required.size} required from HTML/JS)`,
);