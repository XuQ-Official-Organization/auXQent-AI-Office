import { readFileSync } from "node:fs";

const html = readFileSync("public/index.html", "utf8");
const js = readFileSync("public/app.js", "utf8");

const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map((match) => match[1]);
const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index);
const uniqueIds = new Set(ids);
const references = [
  ...[...js.matchAll(/\$\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]),
  ...[...js.matchAll(/getElementById\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]),
];
const missing = [...new Set(references)].filter((id) => !uniqueIds.has(id));

if (duplicates.length || missing.length) {
  if (duplicates.length) console.error("Duplicate HTML IDs:", [...new Set(duplicates)].join(", "));
  if (missing.length) console.error("JavaScript references missing HTML IDs:", missing.join(", "));
  process.exit(1);
}

console.log("UI integrity passed: " + uniqueIds.size + " unique HTML IDs, " + new Set(references).size + " literal JavaScript ID references, 0 duplicates, 0 missing references.");
