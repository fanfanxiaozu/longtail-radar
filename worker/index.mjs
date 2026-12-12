import { createApiEngine } from "../lib/engine.mjs";
import { MemoryCohortAuditor } from "../lib/audit-core.mjs";
import baselineCohort from "./baseline-data.mjs";

let auditor = null;
let engine = null;

function getRuntime() {
  if (!auditor) auditor = new MemoryCohortAuditor(baselineCohort);
  if (!engine) {
    engine = createApiEngine({
      getApiKey: (env) => env?.COINGECKO_API_KEY || "",
      auditor,
    });
  }
  return { auditor, engine };
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/api/health") {
        return new Response(
          JSON.stringify({
            ok: true,
            runtime: "cloudflare-worker",
            hasApiKey: Boolean(env?.COINGECKO_API_KEY),
          }),
          {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
          }
        );
      }

      const rt = getRuntime();
      if (url.pathname.startsWith("/api/")) {
        const headers = {};
        for (const [k, v] of request.headers.entries()) {
          headers[k.toLowerCase()] = v;
        }
        const out = await rt.engine.dispatch({
          method: request.method,
          url,
          headers,
          getBody: async () => {
            const txt = await request.text();
            return txt ? JSON.parse(txt) : {};
          },
          ip: headers["cf-connecting-ip"] || headers["x-forwarded-for"]?.split(",")[0]?.trim() || "edge",
          env,
        });
        return new Response(out.body, { status: out.status, headers: out.headers });
      }

      return new Response("Not found", { status: 404 });
    } catch (err) {
      return new Response(
        JSON.stringify({ error: err?.message || String(err), stack: err?.stack || "" }),
        { status: 500, headers: { "content-type": "application/json; charset=utf-8" } }
      );
    }
  },
};
