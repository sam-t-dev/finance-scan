import fs from "fs";
import path from "path";

const root = path.dirname(new URL(import.meta.url).pathname);

function stripExports(src) {
  let s = src.replace(/^export \{[\s\S]*\};?\s*$/m, "");
  s = s.replace(/^export (function|const|async function) /gm, "$1 ");
  s = s.replace(/^import .+ from .+;\s*$/gm, "");
  return s;
}

const swingSrc = stripExports(fs.readFileSync(path.join(root, "..", "scan-swing-levels.mjs"), "utf8"));
const scoringSrc = stripExports(fs.readFileSync(path.join(root, "..", "scan-scoring.mjs"), "utf8"));
const body = swingSrc.trim() + "\n\n" + scoringSrc.trim();
const out = `/* Generated from scan-scoring.mjs + scan-swing-levels.mjs — run: node scripts/build-scoring-browser.mjs */
(function (root) {
${body
  .split("\n")
  .map((line) => "  " + line)
  .join("\n")}
  const api = {
    DEFAULT_RULES,
    TIGHT_CHECK_NAMES,
    TECH_CHECK_NAMES,
    num,
    sma,
    slope,
    rsi,
    atr,
    fiveChecks,
    passesLoose,
    qoqRevenue,
    tightChecks,
    weekPlus,
    babySignal,
    calendarDays,
    eventText,
    parseNextEvent,
    parseListedEvent,
    eventInside5,
    materialNewsInside5,
    confidenceFromChecks,
    sizeFromScore,
    isRateHeadline,
    isAiSectorHeadline,
    isMaterialHeadline,
    parseNews,
    newsMoveLine,
    epsBeatRatio,
    checksRecord,
    scorePassingRow,
    buildScanNotes,
    looseInputsMissing,
    tightInputsMissing,
    fundamentalCell,
    qoqRevenue,
    scanTradeLevels,
    signalToSide,
  };
  if (typeof globalThis !== "undefined") Object.assign(globalThis, api);
  else if (typeof root !== "undefined") Object.assign(root, api);
})(typeof globalThis !== "undefined" ? globalThis : this);
`;
const dest = path.join(root, "..", "scan-scoring.browser.js");
fs.writeFileSync(dest, out);
console.log("wrote", dest);