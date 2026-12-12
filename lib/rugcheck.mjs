/**
 * RugCheck API client for Solana LP lock %, Token-2022 program detection,
 * and on-chain risk flags (no API key required).
 */

const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const rugCache = new Map();
const RUG_TTL_MS = 10 * 60_000;
const ERR_TTL_MS = 60_000;

export async function getRugCheckSummary(mint) {
  if (!mint) return { available: false, error: "Missing mint" };
  const cached = rugCache.get(mint);
  if (cached && cached.until > Date.now()) {
    return { ...cached.data, cached: true };
  }

  try {
    const res = await fetch(
      `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(mint)}/report/summary`,
      {
        headers: { accept: "application/json", "user-agent": "LongTailRadar/2.0" },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!res.ok) {
      throw new Error(`RugCheck HTTP ${res.status}`);
    }
    const raw = await res.json();
    const risks = Array.isArray(raw?.risks) ? raw.risks : [];
    const normalized = {
      available: true,
      tokenProgram: raw?.tokenProgram || null,
      isToken2022: raw?.tokenProgram === TOKEN_2022_PROGRAM,
      tokenType: raw?.tokenType || null,
      lpLockedPct: raw?.lpLockedPct != null && Number.isFinite(Number(raw.lpLockedPct)) ? Number(raw.lpLockedPct) : null,
      score: raw?.score != null ? Number(raw.score) : null,
      scoreNormalised: raw?.score_normalised != null ? Number(raw.score_normalised) : null,
      dangerCount: risks.filter((r) => r.level === "danger").length,
      warnCount: risks.filter((r) => r.level === "warn").length,
      risks: risks.slice(0, 12).map((r) => ({
        name: r.name || "Risk",
        level: r.level || "warn",
        value: r.value || "",
        description: r.description || "",
        score: r.score ?? null,
      })),
      error: null,
    };
    rugCache.set(mint, { data: normalized, until: Date.now() + RUG_TTL_MS });
    return normalized;
  } catch (err) {
    const failed = { available: false, error: err.message || "RugCheck unavailable", risks: [] };
    rugCache.set(mint, { data: failed, until: Date.now() + ERR_TTL_MS });
    return failed;
  }
}
