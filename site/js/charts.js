import { esc, fmtUsd, fmtNum, fmtPct } from "./api.js";

/**
 * Authentic mini sparkline: prefers real 24h hourly OHLCV closes (>= 4 points)
 * and falls back to multi-horizon real CoinGecko percentage anchors (-24h -> -5m -> now).
 * Color strictly matches the plotted start-to-end slope (never mismatched).
 */
export function renderRealMiniTrend(asset) {
  let vals = null;
  let sourceLabel = "";
  if (Array.isArray(asset?.ohlcvCloses) && asset.ohlcvCloses.length >= 4) {
    vals = asset.ohlcvCloses.map(Number).filter(Number.isFinite);
    sourceLabel = `24h hourly OHLCV (${vals.length} real points)`;
  } else if (Array.isArray(asset?.trajectory) && asset.trajectory.length >= 3) {
    vals = asset.trajectory.map((p) => Number(p.val)).filter(Number.isFinite);
    sourceLabel = `Multi-horizon trajectory (${vals.length} real anchors)`;
  }
  if (!vals || vals.length < 3) {
    return `<span class="cell-sub" title="Insufficient price history">—</span>`;
  }

  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = max - min || 1;
  const W = 76;
  const H = 24;
  const coords = vals.map((v, i) => [
    (i / (vals.length - 1)) * (W - 6) + 3,
    H - 4 - ((v - min) / range) * (H - 8),
  ]);
  const pts = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const areaPts = `3,${H - 1} ${pts} ${(W - 3).toFixed(1)},${H - 1}`;
  const isUp = vals[vals.length - 1] >= vals[0];
  const stroke = isUp ? "#9be23f" : "#fa6b78";
  const fill = isUp ? "rgba(155, 226, 63, 0.14)" : "rgba(250, 107, 120, 0.14)";
  const [lastX, lastY] = coords[coords.length - 1];

  return `<svg class="sparkline" viewBox="0 0 ${W} ${H}" aria-label="${esc(sourceLabel)}"><title>${esc(sourceLabel)}</title><polygon points="${areaPts}" fill="${fill}"/><polyline points="${pts}" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="1.8" fill="${stroke}"/></svg>`;
}

/**
 * Interactive 24h-48h hourly OHLCV close chart with high/low/drawdown labels & hover tooltip.
 */
export function mountOhlcvChart(container, candles = []) {
  if (!container) return;
  if (!Array.isArray(candles) || candles.length < 2) {
    container.innerHTML = `<p class="text-muted" style="font-size:12px">Hourly pool OHLCV candles unavailable for this pool.</p>`;
    return;
  }
  const closes = candles.map((c) => Number(c.close)).filter(Number.isFinite);
  const lows = candles.map((c) => Number(c.low || c.close)).filter(Number.isFinite);
  const highs = candles.map((c) => Number(c.high || c.close)).filter(Number.isFinite);
  const min = Math.min(...lows, ...closes);
  const max = Math.max(...highs, ...closes);
  const range = max - min || 1;
  const W = 680;
  const H = 130;

  let peak = closes[0];
  let maxDd = 0;
  for (const c of candles) {
    if (c.high > peak) peak = c.high;
    const dd = (c.low - peak) / peak;
    if (dd < maxDd) maxDd = dd;
  }

  const pts = candles.map((c, i) => {
    const x = (i / (candles.length - 1)) * (W - 12) + 6;
    const y = H - 10 - ((c.close - min) / range) * (H - 22);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const firstTime = new Date(candles[0].ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const lastTime = new Date(candles[candles.length - 1].ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

  container.innerHTML = `
    <div class="chart-box">
      <div class="chart-tooltip" hidden></div>
      <svg class="sparkline-large" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <polyline points="${pts.join(" ")}" />
      </svg>
      <div class="chart-axis">
        <span>${esc(firstTime)} · Low ${fmtUsd(min)}</span>
        <span>Max DD ${(maxDd * 100).toFixed(1)}% · High ${fmtUsd(max)}</span>
        <span>${esc(lastTime)} · Last ${fmtUsd(closes[closes.length - 1])}</span>
      </div>
    </div>
  `;

  const svg = container.querySelector("svg");
  const tip = container.querySelector(".chart-tooltip");
  svg.addEventListener("mousemove", (e) => {
    const rect = svg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (candles.length - 1));
    const c = candles[idx];
    if (!c) return;
    const t = new Date(c.ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    tip.hidden = false;
    tip.textContent = `${t} · Close ${fmtUsd(c.close)}`;
  });
  svg.addEventListener("mouseleave", () => { tip.hidden = true; });
}

/**
 * Interactive 7-day Token Holders growth chart with real timestamps,
 * hover tooltip, and airdrop/sybil spike warning badge.
 */
export function mountHoldersChart(container, summary) {
  if (!container) return;
  if (!summary || !Array.isArray(summary.points) || summary.points.length < 2) {
    container.innerHTML = `<p class="text-muted" style="font-size:12px">7-day holder history unavailable for this token.</p>`;
    return;
  }

  const points = summary.points;
  const counts = points.map((p) => p.count);
  const min = Math.min(...counts);
  const max = Math.max(...counts);
  const range = max - min || 1;
  const W = 680;
  const H = 115;
  const pts = counts
    .map((v, i) => `${((i / (counts.length - 1)) * (W - 12) + 6).toFixed(1)},${(H - 10 - ((v - min) / range) * (H - 20)).toFixed(1)}`)
    .join(" ");

  const fmtTime = (iso) => {
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "Start";
    return new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  };

  const spike = summary.spikeAnomaly;
  const spikeBadge = spike?.detected
    ? `<div class="holder-anomaly">⚠ Holder spike anomaly: +${Number(spike.jumpAbs).toLocaleString("en-US")} (+${spike.jumpPct}%) in ≤2h (${esc(fmtTime(spike.at))})${spike.flatAfter ? ", then flat" : ""} — possible airdrop / sybil spray</div>`
    : "";

  container.innerHTML = `
    ${spikeBadge}
    <div class="chart-box">
      <div class="chart-tooltip" hidden></div>
      <svg class="sparkline-large holders" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <polyline points="${pts}" />
      </svg>
      <div class="chart-axis">
        <span>${esc(fmtTime(summary.startAt || points[0].at))} · ${Number(summary.start).toLocaleString("en-US")} holders</span>
        <span>Net change: <strong class="${(summary.netPct ?? 0) >= 0 ? "text-lime" : "text-red"}">${fmtPct(summary.netPct)}</strong></span>
        <span>${esc(fmtTime(summary.endAt || points[points.length - 1].at))} · ${Number(summary.end).toLocaleString("en-US")} holders</span>
      </div>
    </div>
  `;

  const svg = container.querySelector("svg");
  const tip = container.querySelector(".chart-tooltip");
  svg.addEventListener("mousemove", (e) => {
    const rect = svg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * (points.length - 1));
    const p = points[idx];
    if (!p) return;
    tip.hidden = false;
    tip.textContent = `${fmtTime(p.at)} · ${Number(p.count).toLocaleString("en-US")} holders`;
  });
  svg.addEventListener("mouseleave", () => {
    tip.hidden = true;
  });
}

/**
 * Jupiter 4-tier slippage ladder visualization.
 */
export function renderSlippageLadderHtml(ladderObj, maxSlippagePct = 3) {
  const rows = ladderObj?.ladder || [];
  if (!rows.length) {
    return `<p class="text-muted" style="font-size:12px">Jupiter liquidity ladder unavailable.</p>`;
  }
  const cap = Math.max(maxSlippagePct * 2, 10);
  return `
    <div class="ladder-rows">
      ${rows
        .map((r) => {
          const loss = r.sellable && r.roundTripLossPct != null ? r.roundTripLossPct : null;
          const pctWidth = loss != null ? Math.min(100, (loss / cap) * 100) : 100;
          const cls = loss == null || loss > 15 ? "bad" : loss > maxSlippagePct ? "warn" : "";
          const label = !r.buyable
            ? "No buy route"
            : !r.sellable
              ? "UNSELLABLE"
              : `${loss.toFixed(2)}% RT (imp ${((r.buyImpactPct || 0) + (r.sellImpactPct || 0)).toFixed(2)}%)`;
          return `
            <div class="ladder-row">
              <span>${fmtUsd(r.usdAmount)}</span>
              <div class="ladder-track"><div class="ladder-fill ${cls}" style="width:${pctWidth.toFixed(1)}%"></div></div>
              <span class="${cls ? `text-${cls === "bad" ? "red" : "amber"}` : "text-lime"}">${esc(label)}</span>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}
