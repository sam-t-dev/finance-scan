import fs from "fs";
import path from "path";

const root = path.dirname(new URL(import.meta.url).pathname);
const srcPath = path.join(root, "..", "scan-scoring.mjs");
let src = fs.readFileSync(srcPath, "utf8");
src = src.replace(/^export \{[\s\S]*\};?\s*$/m, "");
src = src.replace(/^export (function|const|async function) /gm, "$1 ");
const out = `/* Generated from scan-scoring.mjs — run: node scripts/build-scoring-browser.mjs */
(function (root) {
${src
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
  };
  if (typeof globalThis !== "undefined") Object.assign(globalThis, api);
  else if (typeof root !== "undefined") Object.assign(root, api);
})(typeof globalThis !== "undefined" ? globalThis : this);
`;
const dest = path.join(root, "..", "scan-scoring.browser.js");
fs.writeFileSync(dest, out);
console.log("wrote", dest);