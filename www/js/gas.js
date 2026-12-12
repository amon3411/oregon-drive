// Gas prices without a paid feed: the free EIA weekly regional average, plus prices you log at stations yourself.
import { store } from "./store.js";
import { fetchJson, cacheGet, cacheSet } from "./net.js";

const EIA = "https://api.eia.gov/v2/petroleum/pri/gnd/data/";

// Pick the West Coast (excluding California, the closest EIA series to Oregon) from EIA's weekly rows; fall back to any West Coast row.
export function parseEia(j) {
  const rows = ((j && j.response && j.response.data) || []).filter(r => r.value != null && isFinite(+r.value));
  const name = r => String(r["area-name"] || "");
  const pick = rows.find(r => /west coast/i.test(name(r)) && /(except|less|excl|without)/i.test(name(r)) && /california/i.test(name(r)))
    || rows.find(r => /west coast|padd 5/i.test(name(r)));
  return pick ? { price: +(+pick.value).toFixed(2), area: name(pick).replace(/\s*\(.*?\)\s*/g, " ").replace(/\s+/g, " ").trim(), period: pick.period } : null;
}
export async function loadEia(key) {
  if (!key) return null;
  const hit = cacheGet("eia1", 12 * 3600 * 1000); if (hit) return hit;
  const qs = `api_key=${encodeURIComponent(key)}&frequency=weekly&data[0]=value&facets[product][]=EPMR&sort[0][column]=period&sort[0][direction]=desc&length=80`;
  const out = parseEia(await fetchJson(`${EIA}?${qs}`, { timeout: 15000 }));
  if (out) cacheSet("eia1", out);
  return out;
}

// Prices you saw at the pump, kept on this phone: { stationId: { p: 3.89, t: ms } }
const KEY = "gasprices";
export const getPrices = () => { try { return JSON.parse(store.get(KEY)) || {}; } catch (e) { return {}; } };
export function setPrice(id, price, now = Date.now()) {
  const all = getPrices(), p = +price;
  if (!(p > 0.5 && p < 20)) return false;
  all[id] = { p: +p.toFixed(2), t: now };
  const keep = Object.entries(all).sort((a, b) => b[1].t - a[1].t).slice(0, 300);   // newest 300 only
  store.set(KEY, JSON.stringify(Object.fromEntries(keep)));
  return true;
}
export function ageText(t, now = Date.now()) {
  const h = Math.max(0, (now - t) / 3600000);
  if (h < 1) return "just now"; if (h < 24) return Math.round(h) + " h ago";
  const d = Math.round(h / 24); return d === 1 ? "yesterday" : d + " days ago";
}
export const isStale = (t, now = Date.now()) => now - t > 14 * 86400000;
