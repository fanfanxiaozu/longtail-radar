import fs from "node:fs";

fs.mkdirSync("site/lib", { recursive: true });
fs.copyFileSync("lib/scoring.mjs", "site/lib/scoring.mjs");

const baseline = fs.readFileSync("site/data/audit-baseline.json", "utf8").trim();
fs.writeFileSync("worker/baseline-data.mjs", `export default ${baseline};\n`);
console.log("Prepared site/lib/scoring.mjs and worker/baseline-data.mjs for Cloudflare.");
