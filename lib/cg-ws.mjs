/**
 * Server-side CoinGecko Pro WebSocket-to-SSE Sentinel Hub for Arbitrage Desk.
 * Uses Node.js built-in WebSocket & fetch with zero external dependencies.
 * Keeps COINGECKO_API_KEY strictly server-side and dynamically tracks up to 80
 * Solana tokens (Core + Trending + Liquid Megafilter + live Scanner discoveries).
 */

const STABLE_SKIP_MINTS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "So11111111111111111111111111111111111111112", // WSOL
]);

export function parseCoinGeckoWsMessage(raw, universe = []) {
  let msg = raw;
  if (typeof raw === "string") {
    try {
      msg = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!msg || typeof msg !== "object") return null;

  if (["ping", "welcome", "confirm_subscription", "reject_subscription"].includes(msg.type)) {
    return null;
  }

  const p = msg.message && typeof msg.message === "object" ? msg.message : msg;
  if (!p || typeof p !== "object") return null;

  const ch = p.c;
  const priceUsd = Number(p.p);
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;
  const ts = Number(p.t) > 0 ? Number(p.t) * 1000 : Date.now();
  const list = universe instanceof Map ? [...universe.values()] : Array.isArray(universe) ? universe : [...universe];

  if (ch === "C1" && p.i) {
    const coinId = String(p.i);
    const match = list.find((u) => u.coinId === coinId);
    const symbol = match?.symbol || (coinId === "solana" ? "SOL" : coinId.toUpperCase());
    return {
      channel: "C1",
      coinId,
      mint: match?.mint || null,
      symbol,
      priceUsd,
      change24h: Number.isFinite(Number(p.pp)) ? Number(p.pp) : null,
      ts,
    };
  }

  if (ch === "G1" && p.ta) {
    const mint = String(p.ta);
    const match = list.find((u) => u.mint === mint);
    return {
      channel: "G1",
      network: String(p.n || "solana"),
      coinId: match?.coinId || null,
      mint,
      symbol: match?.symbol || mint.slice(0, 6),
      priceUsd,
      reserveUsd: Number.isFinite(Number(p.r)) ? Number(p.r) : null,
      poolAddress: p.pa ? String(p.pa) : null,
      ts,
    };
  }

  return null;
}

export function createCoinGeckoStreamHub({ getApiKey, universe = [], maxTokens = 80 }) {
  const clients = new Set();
  const channels = new Set();
  const confirmedIdentifiers = new Map();
  const universeMap = new Map();
  const sentinelState = new Map();

  for (const t of universe) {
    if (!t?.coinId || !t?.mint) continue;
    universeMap.set(t.coinId, {
      coinId: t.coinId,
      mint: t.mint,
      symbol: t.symbol || t.coinId.toUpperCase(),
      name: t.name || t.symbol || t.coinId,
      image: t.image || null,
      source: t.source || "core",
    });
  }

  let ws = null;
  let reconnectTimer = null;
  let idleTimer = null;
  let keepaliveTimer = null;
  let subSyncTimer = null;
  let backoffMs = 3000;
  let lastDiscoveryAt = 0;
  let discovering = null;

  const status = {
    connected: false,
    state: "idle",
    reason: "Standby (connects when Arbitrage Desk opens)",
    tickCount: 0,
    lastTickAt: null,
    trackedCount: universeMap.size,
    scannerCount: 0,
    channels: [],
  };

  function countScannerTokens() {
    let n = 0;
    for (const t of universeMap.values()) {
      if (t.source === "scanner") n++;
    }
    return n;
  }

  function writeSse(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      clients.delete(res);
    }
  }

  function broadcast(event, data) {
    for (const res of [...clients]) {
      writeSse(res, event, data);
    }
  }

  function publishStatus(patch = {}) {
    Object.assign(status, patch, {
      channels: [...channels],
      trackedCount: universeMap.size,
      scannerCount: countScannerTokens(),
    });
    broadcast("status", status);
  }

  function sendSetTokensForChannel(channelName, identifier) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      if (channelName === "CGSimplePrice") {
        const coinIds = ["solana", ...[...universeMap.values()].map((u) => u.coinId).filter(Boolean)];
        ws.send(
          JSON.stringify({
            command: "message",
            identifier,
            data: JSON.stringify({
              coin_id: [...new Set(coinIds)],
              vs_currencies: ["usd"],
              action: "set_tokens",
            }),
          })
        );
      } else if (channelName === "OnchainSimpleTokenPrice") {
        const addrs = [...universeMap.values()].map((u) => `solana:${u.mint}`).filter(Boolean);
        ws.send(
          JSON.stringify({
            command: "message",
            identifier,
            data: JSON.stringify({
              "network_id:token_addresses": [...new Set(addrs)],
              action: "set_tokens",
            }),
          })
        );
      }
    } catch {
      // Ignore send failure during close transition
    }
  }

  function schedulePushSubscriptions() {
    if (!ws || ws.readyState !== WebSocket.OPEN || !confirmedIdentifiers.size) return;
    if (subSyncTimer) return;
    subSyncTimer = setTimeout(() => {
      subSyncTimer = null;
      for (const [ch, idStr] of confirmedIdentifiers.entries()) {
        sendSetTokensForChannel(ch, idStr);
      }
    }, 350);
  }

  function ingestTokens(tokens = []) {
    let changed = 0;
    const added = [];
    for (const raw of tokens || []) {
      const coinId = String(raw?.coinId || "").trim();
      const mint = String(raw?.mint || "").trim();
      if (!coinId || !mint || STABLE_SKIP_MINTS.has(mint)) continue;

      const rawImg = String(raw?.image || "");
      const cleanImg = /^https?:\/\//i.test(rawImg) && !/missing(_[a-z]+)?\.png/i.test(rawImg) ? rawImg : null;
      const incomingSource = raw?.source || "scanner";
      const existing = universeMap.get(coinId);

      if (existing) {
        if (existing.source !== "core" && incomingSource === "scanner" && existing.source !== "scanner") {
          existing.source = "scanner";
          changed++;
        }
        if (!existing.image && cleanImg) existing.image = cleanImg;
        continue;
      }

      if (universeMap.size >= maxTokens) continue;
      const rec = {
        coinId,
        mint,
        symbol: String(raw?.symbol || coinId).toUpperCase(),
        name: String(raw?.name || raw?.symbol || coinId),
        image: cleanImg,
        source: incomingSource,
      };
      universeMap.set(coinId, rec);
      added.push(rec);
      changed++;
    }

    if (changed > 0) {
      publishStatus({});
      if (clients.size) {
        broadcast("universe", {
          trackedCount: universeMap.size,
          scannerCount: countScannerTokens(),
          tokens: [...universeMap.values()],
        });
      }
      schedulePushSubscriptions();
    }
    return { addedCount: added.length, trackedCount: universeMap.size, scannerCount: countScannerTokens() };
  }

  async function discoverDynamicUniverse() {
    const now = Date.now();
    if (now - lastDiscoveryAt < 10 * 60_000 && universeMap.size >= 25) return;
    if (discovering) return discovering;

    const apiKey = typeof getApiKey === "function" ? getApiKey() : "";
    if (!apiKey) return;

    discovering = (async () => {
      try {
        const headers = { accept: "application/json", "x-cg-pro-api-key": apiKey };
        const urls = [
          {
            source: "trending",
            url: "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/trending_pools?include=base_token&page=1",
          },
          {
            source: "liquid",
            url: "https://pro-api.coingecko.com/api/v3/onchain/pools/megafilter?networks=solana&include=base_token&reserve_in_usd_min=50000&h24_volume_usd_min=50000&sort=h24_volume_usd_desc&page=1",
          },
          {
            source: "liquid",
            url: "https://pro-api.coingecko.com/api/v3/onchain/pools/megafilter?networks=solana&include=base_token&reserve_in_usd_min=50000&h24_volume_usd_min=50000&sort=h24_volume_usd_desc&page=2",
          },
        ];

        const settled = await Promise.allSettled(
          urls.map(async (u) => {
            const res = await fetch(u.url, { headers, signal: AbortSignal.timeout(10_000) });
            if (!res.ok) return [];
            const data = await res.json();
            return (data?.included || [])
              .filter((item) => item?.type === "token")
              .map((item) => {
                const a = item.attributes || {};
                return {
                  coinId: a.coingecko_coin_id || "",
                  mint: a.address || "",
                  symbol: a.symbol || "",
                  name: a.name || "",
                  image: a.image_url || "",
                  source: u.source,
                };
              })
              .filter((t) => t.coinId && t.mint);
          })
        );

        const batch = settled.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
        if (batch.length) {
          lastDiscoveryAt = Date.now();
          ingestTokens(batch);
        }
      } catch {
        // Optional dynamic discovery; keep core + scanner tokens running
      } finally {
        discovering = null;
      }
    })();
    return discovering;
  }

  function ensureKeepalive() {
    if (keepaliveTimer) return;
    keepaliveTimer = setInterval(() => {
      if (!clients.size) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
        return;
      }
      for (const res of [...clients]) {
        try {
          res.write(": keepalive\n\n");
        } catch {
          clients.delete(res);
        }
      }
    }, 20_000);
  }

  function teardownUpstream(reason = "Idle standby") {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (subSyncTimer) {
      clearTimeout(subSyncTimer);
      subSyncTimer = null;
    }
    confirmedIdentifiers.clear();
    if (ws) {
      const ref = ws;
      ws = null;
      try {
        ref.close();
      } catch {
        // Ignore close errors
      }
    }
    channels.clear();
    publishStatus({ connected: false, state: "idle", reason });
  }

  function scheduleReconnect(reason) {
    if (!clients.size || reconnectTimer) return;
    const waitMs = backoffMs;
    backoffMs = Math.min(30_000, backoffMs * 2);
    publishStatus({ connected: false, state: "reconnecting", reason });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (clients.size) connectUpstream();
    }, waitMs);
  }

  function recordTick(tick) {
    status.tickCount += 1;
    status.lastTickAt = tick.ts;
    const key = tick.coinId || tick.mint;
    if (key && key !== "solana") {
      const meta = universeMap.get(key);
      const cur = sentinelState.get(key) || {
        coinId: meta?.coinId || tick.coinId,
        mint: meta?.mint || tick.mint,
        symbol: meta?.symbol || tick.symbol,
        name: meta?.name || tick.symbol,
        image: meta?.image || null,
        source: meta?.source || "core",
        cexUsd: null,
        dexUsd: null,
        rawSpreadPct: null,
        direction: null,
        reserveUsd: null,
        lastAt: tick.ts,
      };
      if (tick.channel === "C1") cur.cexUsd = tick.priceUsd;
      else if (tick.channel === "G1") {
        cur.dexUsd = tick.priceUsd;
        if (tick.reserveUsd != null) cur.reserveUsd = tick.reserveUsd;
      }
      cur.lastAt = tick.ts;
      if (cur.cexUsd > 0 && cur.dexUsd > 0) {
        const low = Math.min(cur.cexUsd, cur.dexUsd);
        const high = Math.max(cur.cexUsd, cur.dexUsd);
        cur.rawSpreadPct = Math.round(((high - low) / low) * 10000) / 100;
        cur.direction = cur.dexUsd > cur.cexUsd ? "CEX -> DEX" : "DEX -> CEX";
      }
      sentinelState.set(key, cur);
    }

    return {
      ...tick,
      tickCount: status.tickCount,
      trackedCount: universeMap.size,
      scannerCount: countScannerTokens(),
    };
  }

  function connectUpstream() {
    const apiKey = typeof getApiKey === "function" ? getApiKey() : "";
    if (!apiKey) {
      publishStatus({ connected: false, state: "disabled", reason: "COINGECKO_API_KEY not configured" });
      return;
    }
    if (typeof WebSocket !== "function") {
      publishStatus({ connected: false, state: "unsupported", reason: "Runtime WebSocket missing" });
      return;
    }
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    channels.clear();
    confirmedIdentifiers.clear();
    publishStatus({ connected: false, state: "connecting", reason: "Opening CoinGecko Pro WS..." });

    const wsUrl = `wss://stream.coingecko.com/v1?x_cg_pro_api_key=${encodeURIComponent(apiKey)}`;
    let sock;
    try {
      sock = new WebSocket(wsUrl);
    } catch (err) {
      scheduleReconnect(err?.message || "WebSocket constructor error");
      return;
    }
    ws = sock;

    sock.addEventListener("open", () => {
      if (ws !== sock) return;
      backoffMs = 3000;
      try {
        sock.send(JSON.stringify({ command: "subscribe", identifier: JSON.stringify({ channel: "CGSimplePrice" }) }));
        sock.send(
          JSON.stringify({ command: "subscribe", identifier: JSON.stringify({ channel: "OnchainSimpleTokenPrice" }) })
        );
      } catch {
        // Handled on close
      }
      publishStatus({ connected: true, state: "connected", reason: "Subscribing C1 (CEX) + G1 (DEX)..." });
    });

    sock.addEventListener("message", (ev) => {
      if (ws !== sock) return;
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object" || msg.type === "ping") return;

      if (msg.type === "confirm_subscription" && msg.identifier) {
        try {
          const id = JSON.parse(msg.identifier);
          if (id.channel === "CGSimplePrice") {
            confirmedIdentifiers.set("CGSimplePrice", msg.identifier);
            sendSetTokensForChannel("CGSimplePrice", msg.identifier);
            channels.add("C1");
          } else if (id.channel === "OnchainSimpleTokenPrice") {
            confirmedIdentifiers.set("OnchainSimpleTokenPrice", msg.identifier);
            sendSetTokensForChannel("OnchainSimpleTokenPrice", msg.identifier);
            channels.add("G1");
          }
          publishStatus({
            connected: true,
            state: "connected",
            reason: `Streaming ${universeMap.size} Solana tokens (C1 + G1)`,
          });
        } catch {
          // Ignore malformed identifier
        }
        return;
      }

      const tick = parseCoinGeckoWsMessage(msg, universeMap);
      if (!tick) return;
      const enriched = recordTick(tick);
      broadcast("tick", enriched);
    });

    sock.addEventListener("error", () => {
      if (ws !== sock) return;
    });

    sock.addEventListener("close", (ev) => {
      if (ws !== sock) return;
      ws = null;
      channels.clear();
      confirmedIdentifiers.clear();
      const reason =
        ev.code === 1006
          ? "WS upgrade blocked or dropped (REST Poll active)"
          : `WS closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`;
      if (clients.size) {
        scheduleReconnect(reason);
      } else {
        publishStatus({ connected: false, state: "idle", reason: "Idle standby" });
      }
    });
  }

  function addClient(req, res) {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });

    clients.add(res);
    publishStatus({});
    writeSse(res, "snapshot", {
      trackedCount: universeMap.size,
      scannerCount: countScannerTokens(),
      tokens: [...universeMap.values()],
      prices: [...sentinelState.values()],
    });

    ensureKeepalive();
    connectUpstream();
    void discoverDynamicUniverse();

    req.on("close", () => {
      clients.delete(res);
      try {
        res.end();
      } catch {
        // Ignore already ended
      }
      if (!clients.size && !idleTimer) {
        idleTimer = setTimeout(() => {
          idleTimer = null;
          if (!clients.size) teardownUpstream("Idle standby");
        }, 15_000);
      }
    });
  }

  return {
    addClient,
    ingestTokens,
    discoverDynamicUniverse,
    getStatus: () => ({
      ...status,
      trackedCount: universeMap.size,
      scannerCount: countScannerTokens(),
      clients: clients.size,
    }),
    closeAll: () => teardownUpstream("Server stopped"),
  };
}
