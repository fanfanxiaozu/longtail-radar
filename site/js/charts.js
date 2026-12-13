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
 * Interactive OHLC Candlestick + Volume Histogram chart with crosshair & tooltip.
 */
export function mountOhlcvChart(container, candles = [], opts = {}) {
  if (!container) return;
  if (!Array.isArray(candles) || candles.length < 2) {
    container.innerHTML = `<p class="text-muted" style="font-size:12px">OHLCV candles unavailable for this timeframe.</p>`;
    return;
  }

  const normalized = candles
    .map((c) => {
      const close = Number(c.close);
      const open = Number(c.open || close);
      const high = Math.max(Number(c.high || close), open, close);
      const low = Math.min(Number(c.low || close), open, close);
      const vol = Math.max(0, Number(c.vol || 0));
      return { ts: Number(c.ts), open, high, low, close, vol };
    })
    .filter((c) => Number.isFinite(c.ts) && Number.isFinite(c.close) && c.close > 0);

  if (normalized.length < 2) {
    container.innerHTML = `<p class="text-muted" style="font-size:12px">Insufficient OHLCV candles for chart.</p>`;
    return;
  }

  const minLow = Math.min(...normalized.map((c) => c.low));
  const maxHigh = Math.max(...normalized.map((c) => c.high));
  const range = maxHigh - minLow || maxHigh * 0.01 || 1;
  const maxVol = Math.max(0, ...normalized.map((c) => c.vol));
  const totalVol = normalized.reduce((s, c) => s + c.vol, 0);

  let peak = normalized[0].high;
  let maxDd = 0;
  for (const c of normalized) {
    if (c.high > peak) peak = c.high;
    if (peak > 0) {
      const dd = (c.low - peak) / peak;
      if (dd < maxDd) maxDd = dd;
    }
  }

  const W = 680;
  const H = 176;
  const padX = 10;
  const priceTop = 8;
  const priceBottom = 122;
  const priceH = priceBottom - priceTop;
  const volTop = 134;
  const volBottom = 169;
  const volH = volBottom - volTop;
  const plotW = W - padX * 2;
  const slotW = plotW / normalized.length;
  const bodyW = Math.max(2.5, Math.min(11, slotW * 0.64));

  const yPrice = (p) => priceBottom - ((p - minLow) / range) * priceH;

  const glyphs = normalized
    .map((c, i) => {
      const cx = padX + (i + 0.5) * slotW;
      const isUp = c.close >= c.open;
      const color = isUp ? "#34d399" : "#fb7185";
      const yH = yPrice(c.high);
      const yL = yPrice(c.low);
      const yO = yPrice(c.open);
      const yC = yPrice(c.close);
      const rectTop = Math.min(yO, yC);
      const rectH = Math.max(1.8, Math.abs(yC - yO));

      const vH = maxVol > 0 ? Math.max(c.vol > 0 ? 2 : 0, (c.vol / maxVol) * volH) : 0;
      const vY = volBottom - vH;

      return `
        <line class="ohlc-wick" x1="${cx.toFixed(1)}" y1="${yH.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yL.toFixed(1)}" stroke="${color}" stroke-width="1.3"/>
        <rect class="ohlc-candle" x="${(cx - bodyW / 2).toFixed(1)}" y="${rectTop.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${rectH.toFixed(1)}" rx="1" fill="${color}"/>
        ${vH > 0 ? `<rect class="ohlc-vol" x="${(cx - bodyW / 2).toFixed(1)}" y="${vY.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${vH.toFixed(1)}" rx="1" fill="${color}" fill-opacity="0.34"/>` : ""}
      `;
    })
    .join("");

  const tf = opts.timeframe || "1h";
  const fmtT = (ts) =>
    new Date(ts).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const firstTime = fmtT(normalized[0].ts);
  const lastTime = fmtT(normalized[normalized.length - 1].ts);

  container.innerHTML = `
    <div class="chart-box">
      <div class="chart-tooltip" hidden></div>
      <svg class="ohlcv-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="${esc(tf)} OHLC candlestick and volume chart">
        <line x1="${padX}" y1="128" x2="${W - padX}" y2="128" stroke="#1e2833" stroke-width="1"/>
        ${glyphs}
        <line class="ohlc-crosshair" x1="0" y1="6" x2="0" y2="${volBottom}" stroke="#93a3b0" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>
      </svg>
      <div class="chart-axis">
        <span>${esc(firstTime)} · Low ${fmtUsd(minLow)}</span>
        <span>${normalized.length}×${esc(tf)} · Max DD ${(maxDd * 100).toFixed(1)}% · Vol ${fmtUsd(totalVol)}</span>
        <span>${esc(lastTime)} · Last ${fmtUsd(normalized[normalized.length - 1].close)}</span>
      </div>
    </div>
  `;

  const svg = container.querySelector("svg.ohlcv-svg");
  const tip = container.querySelector(".chart-tooltip");
  const crosshair = container.querySelector(".ohlc-crosshair");
  svg.addEventListener("mousemove", (e) => {
    const rect = svg.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const idx = Math.min(normalized.length - 1, Math.max(0, Math.floor(ratio * normalized.length)));
    const c = normalized[idx];
    if (!c) return;
    const cx = padX + (idx + 0.5) * slotW;
    if (crosshair) {
      crosshair.setAttribute("x1", cx.toFixed(1));
      crosshair.setAttribute("x2", cx.toFixed(1));
      crosshair.setAttribute("visibility", "visible");
    }
    tip.hidden = false;
    tip.textContent = `${fmtT(c.ts)} · O ${fmtUsd(c.open)} H ${fmtUsd(c.high)} L ${fmtUsd(c.low)} C ${fmtUsd(c.close)} · Vol ${fmtUsd(c.vol)}`;
  });
  svg.addEventListener("mouseleave", () => {
    tip.hidden = true;
    if (crosshair) crosshair.setAttribute("visibility", "hidden");
  });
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
