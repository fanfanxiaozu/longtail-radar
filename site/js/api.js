export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const esc = (s = "") =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const shortAddr = (s = "") => (s.length > 12 ? `${s.slice(0, 5)}…${s.slice(-4)}` : s);

export function renderTokenIcon(imageUrl, symbol = "?") {
  const initials = String(symbol || "?").replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
  const img = String(imageUrl || "");
  if (/^https?:\/\//i.test(img) && !/missing(_[a-z]+)?\.png/i.test(img)) {
    return `<span class="asset-icon-initials">${esc(initials)}</span><img src="${esc(img)}" data-fallback="${esc(initials)}" alt="" decoding="async">`;
  }
  return `<span class="asset-icon-initials">${esc(initials)}</span>`;
}

export function fmtUsd(n) {
  if (n === null || n === undefined || n === "" || !Number.isFinite(Number(n))) return "—";
  const v = Number(n);
  if (Math.abs(v) >= 1000) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      notation: "compact",
      maximumFractionDigits: 2,
    }).format(v);
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: Math.abs(v) >= 1 ? 2 : 6,
  }).format(v);
}

export function fmtNum(n) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(Number(n));
}

export function fmtPct(n, digits = 1) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return "—";
  const v = Number(n);
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

export function ageLabel(hours) {
  if (hours == null || !Number.isFinite(Number(hours))) return "AGE N/A";
  const h = Number(hours);
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`;
  if (h < 48) return `${Math.floor(h)}h`;
  if (h < 24 * 30) return `${Math.floor(h / 24)}d`;
  return `${Math.floor(h / 720)}mo`;
}

export function showToast(msg) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove("show"), 2800);
}

export const callHistory = [];

export function recordApiCalls(calls = []) {
  if (!Array.isArray(calls) || !calls.length) return;
  const now = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  for (const c of calls) {
    callHistory.unshift({ ...c, at: c.at || now });
  }
  if (callHistory.length > 60) callHistory.length = 60;
  window.dispatchEvent(new CustomEvent("radar:calls"));
}

export async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    ...opts,
    headers: {
      accept: "application/json",
      ...(opts.body ? { "content-type": "application/json" } : {}),
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  if (Array.isArray(data.apiCalls)) recordApiCalls(data.apiCalls);
  return data;
}
