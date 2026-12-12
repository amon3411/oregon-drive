import { NOMINATIM_URL, PHOTON_URL, REGION } from "./config.js";
import { fetchJson } from "./net.js";

const memo = new Map();   // same query twice = no second request

// Turn Photon's GeoJSON into { name, lngLat } rows: "Name, street, city, state".
export function parsePhoton(j) {
  return ((j && j.features) || []).filter(f => f.geometry && f.geometry.coordinates).map(f => {
    const p = f.properties || {}, street = [p.housenumber, p.street].filter(Boolean).join(" ");
    const name = [p.name, street && street !== p.name ? street : "", p.city || p.county || "", p.state || ""].filter(Boolean).join(", ");
    return { name: name || "Unnamed place", lngLat: [f.geometry.coordinates[0], f.geometry.coordinates[1]] };
  });
}

// Search as you type: Photon (built for it, free, OpenStreetMap data), kept to the service area with a bias
// toward Central Oregon. Nominatim's policy forbids client-side autocomplete, so it is only used when the user
// presses Enter (a normal one-off search), or as a fallback for that.
export async function searchPlaces(text, signal, { submit = false } = {}) {
  const key = (submit ? "!" : "") + text.trim().toLowerCase();
  if (memo.has(key)) return memo.get(key);
  const [[w, s], [e, n]] = REGION.bounds;
  let out;
  if (!submit) {
    const [lon, lat] = REGION.center;
    out = parsePhoton(await fetchJson(`${PHOTON_URL}?q=${encodeURIComponent(text)}&limit=6&lang=en&lat=${lat}&lon=${lon}&bbox=${w},${s},${e},${n}`, { signal }));
  } else {
    const j = await fetchJson(`${NOMINATIM_URL}?format=jsonv2&limit=6&countrycodes=us&bounded=1&viewbox=${w},${n},${e},${s}&q=${encodeURIComponent(text)}`, { signal });
    out = j.map(p => ({ name: p.display_name, lngLat: [+p.lon, +p.lat] }));
  }
  memo.set(key, out);
  return out;
}
