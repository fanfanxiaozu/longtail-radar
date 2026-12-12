import { createApiEngine } from "../lib/engine.mjs";
import { MemoryCohortAuditor } from "../lib/audit-core.mjs";

const auditor = new MemoryCohortAuditor();
const engine = createApiEngine({
  getApiKey: (env) => env?.COINGECKO_API_KEY || "",
  auditor,
});

async function ensureBaseline(request, env) {
  if (auditor.seeded || !env?.ASSETS) return;
  try {
    const baseReq = new Request(new URL("/data/audit-baseline.json", request.url));
    const res = await env.ASSETS.fetch(baseReq);
    if (res.ok) {
      const data = await res.json();
      auditor.seed(data);
    }
  } catch {
    // Continue cleanly if baseline asset unavailable
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (url.pathname.startsWith("/api/audit/")) {
        await ensureBaseline(request, env);
      }
      const headers = {};
      for (const [k, v] of request.headers.entries()) {
        headers[k.toLowerCase()] = v;
      }
      const out = await engine.dispatch({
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
    return env.ASSETS.fetch(request);
  },
};
