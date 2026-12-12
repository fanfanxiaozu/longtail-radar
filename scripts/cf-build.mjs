import fs from "node:fs";

fs.mkdirSync("site/lib", { recursive: true });
fs.copyFileSync("lib/scoring.mjs", "site/lib/scoring.mjs");
console.log("Prepared site/lib/scoring.mjs for Cloudflare Assets.");
