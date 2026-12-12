import { store } from "./store.js";

// fetch + JSON with a timeout, and an error that carries the HTTP status.
export async function fetchJson(url, { headers, timeout = 10000, signal } = {}) {
  // In the Android app, call the native HTTP plugin directly (no browser CORS rules).
  const C = typeof window !== "undefined" ? window.Capacitor : null;
  const nativeHttp = C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.CapacitorHttp;
  if (nativeHttp) {
    if (signal && signal.aborted) throw new DOMException("aborted", "AbortError");
    let r;
    try {
      r = await nativeHttp.request({ url, method: "GET", headers: headers || {}, responseType: "json", connectTimeout: timeout, readTimeout: timeout });
    } catch (e) { throw new Error("Native request failed: " + (e && e.message || e)); }
    if (signal && signal.aborted) throw new DOMException("aborted", "AbortError");
    if (r.status < 200 || r.status >= 300) { const e = new Error("HTTP " + r.status); e.status = r.status; throw e; }
    let d = r.data;
    if (typeof d === "string") { try { d = JSON.parse(d); } catch (e) { throw new Error("Reply was not JSON"); } }
    return d;
  }
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  if (signal) signal.addEventListener("abort", () => ctl.abort(), { once: true });
  try {
    const r = await fetch(url, { headers, signal: ctl.signal });
    if (!r.ok) { const e = new Error("HTTP " + r.status); e.status = r.status; throw e; }
    return await r.json();
  } finally { clearTimeout(t); }
}

// Tiny localStorage cache for small, already-trimmed data (never raw API responses).
export function cacheGet(key, maxAgeMs) {
  try {
    const o = JSON.parse(store.get("cache:" + key) || "null");
    return o && Date.now() - o.t <= maxAgeMs ? o.v : null;
  } catch (e) { return null; }
}
export function cacheSet(key, value) { store.set("cache:" + key, JSON.stringify({ t: Date.now(), v: value })); }

// Polling that behaves on a phone: pauses while the app is hidden, never overlaps itself,
// backs off after failures (up to 15 min), and catches up when you come back.
// `fn` returns false to signal a failed attempt.
export function poll(fn, everyMs) {
  let timer, busy = false, fails = 0, last = 0;
  const delay = () => Math.min(everyMs * 2 ** fails, 15 * 60000);
  const schedule = () => { clearTimeout(timer); timer = setTimeout(tick, delay()); };
  async function tick() {
    if (document.hidden || busy) return schedule();
    busy = true;
    let ok = true;
    try { ok = (await fn()) !== false; } catch (e) { ok = false; }
    fails = ok ? 0 : fails + 1;
    busy = false; last = Date.now();
    schedule();
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - last > everyMs) { fails = 0; tick(); } });
  tick();
  return { now: () => { fails = 0; return tick(); } };
}
