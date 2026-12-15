import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CohortAuditor } from "./lib/audit.mjs";
import { createApiEngine, SOLANA_ARB_UNIVERSE } from "./lib/engine.mjs";
import { createCoinGeckoStreamHub } from "./lib/cg-ws.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(ROOT, "site");
const LIB_DIR = path.join(ROOT, "lib");

const envFile = path.join(ROOT, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "").trim();
    }
  }
}

const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || "127.0.0.1";
const API_KEY = process.env.COINGECKO_API_KEY || "";
const ALLOWED_ORIGINS = new Set(
  String(process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);

const DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), "longtail-radar-data")
  : path.join(ROOT, ".data");

const auditor = new CohortAuditor({
  cohortFile: path.join(DATA_DIR, "cohort.json"),
  baselineFile: path.join(SITE, "data", "audit-baseline.json"),
});

const cgWsHub = createCoinGeckoStreamHub({
  getApiKey: () => API_KEY,
  universe: SOLANA_ARB_UNIVERSE,
});
const engine = createApiEngine({
  getApiKey: () => API_KEY,
  auditor,
  allowedOrigins: ALLOWED_ORIGINS,
  onDiscoverTokens: (tokens) => cgWsHub.ingestTokens(tokens),
});

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
};

async function readBody(req, maxBytes = 256_000) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === "string") return req.body ? JSON.parse(req.body) : {};
    if (Buffer.isBuffer(req.body)) return req.body.length ? JSON.parse(req.body.toString("utf8")) : {};
  }
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxBytes) throw new Error("Payload too large");
  }
  return raw ? JSON.parse(raw) : {};
}

async function sendStatic(res, pathname) {
  const cleanPath = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  let target;
  if (cleanPath.startsWith("/lib/")) {
    target = path.join(ROOT, cleanPath);
    if (!target.startsWith(LIB_DIR + path.sep)) {
      res.writeHead(404).end("Not found");
      return;
    }
  } else {
    target = path.join(SITE, cleanPath);
    if (!target.startsWith(SITE + path.sep)) {
      res.writeHead(404).end("Not found");
      return;
    }
  }
  try {
    let file = target;
    if ((await stat(file)).isDirectory()) file = path.join(file, "index.html");
    const ext = path.extname(file);
    res.writeHead(200, {
      "content-type": TYPES[ext] || "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
  }
}

export async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const ip = req.headers["x-forwarded-for"]?.split(",")[0]?.trim() || req.socket?.remoteAddress || "local";

  if (req.method === "GET" && url.pathname === "/api/arb/stream") {
    return cgWsHub.addClient(req, res);
  }

  if (url.pathname.startsWith("/api/")) {
    const out = await engine.dispatch({
      method: req.method,
      url,
      headers: req.headers,
      getBody: () => readBody(req),
      ip,
    });
    res.writeHead(out.status, out.headers);
    res.end(out.body);
    return;
  }

  if (req.method !== "GET") {
    res.writeHead(405, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }
  return sendStatic(res, url.pathname);
}

const isDirectMain =
  !process.env.VERCEL && path.basename(process.argv[1] || "") === "server.mjs";

if (isDirectMain) {
  http.createServer(handleRequest).listen(PORT, HOST, () => {
    console.log(`LongTail Radar v2: http://${HOST}:${PORT}`);
    console.log(API_KEY ? "Data: live CoinGecko Analyst API + Jupiter + RugCheck" : "Data: demo fallback mode (set COINGECKO_API_KEY in .env for live mode)");
  });
}
