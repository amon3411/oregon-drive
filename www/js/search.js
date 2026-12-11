import { NOMINATIM_URL, REGION } from "./config.js";
import { fetchJson } from "./net.js";

const memo = new Map();   // same query twice = no second request

// Place search limited to the service area (free Nominatim; keep requests infrequent).
export async function searchPlaces(text, signal) {
  const key = text.trim().toLowerCase();
  if (memo.has(key)) return memo.get(key);
  const [[w, s], [e, n]] = REGION.bounds;
  const url = `${NOMINATIM_URL}?format=jsonv2&limit=6&countrycodes=us&bounded=1&viewbox=${w},${n},${e},${s}&q=${encodeURIComponent(text)}`;
  const j = await fetchJson(url, { signal });
  const out = j.map(p => ({ name: p.display_name, lngLat: [+p.lon, +p.lat] }));
  memo.set(key, out);
  return out;
}
