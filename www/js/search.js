import { NOMINATIM_URL, PHOTON_URL, REGION } from "./config.js";
import { fetchJson } from "./net.js";
import { haversine } from "./util.js";

const memo = new Map();

// Words that mean "a kind of place": Photon can filter by OpenStreetMap tag, so "gas" finds gas stations, not streets named Gas.
const CATEGORIES = [
  [/^(gas|gas station|fuel|petrol)$/, "amenity:fuel"], [/^(coffee|cafe|coffee shop)$/, "amenity:cafe"],
  [/^(food|restaurant|restaurants|eat|dinner|lunch)$/, "amenity:restaurant"], [/^(fast food|burgers?)$/, "amenity:fast_food"],
  [/^(grocery|groceries|supermarket)$/, "shop:supermarket"], [/^(pharmacy|drug store)$/, "amenity:pharmacy"],
  [/^(hospital|er|emergency room)$/, "amenity:hospital"], [/^(ev|ev charging|charger|charging)$/, "amenity:charging_station"],
  [/^(rest area|restroom|bathroom)$/, "highway:rest_area"], [/^(hotel|motel|lodging)$/, "tourism:hotel"],
  [/^(parking)$/, "amenity:parking"], [/^(atm|bank)$/, "amenity:bank"]
];
export function categoryTag(text) { const t = text.trim().toLowerCase(); const c = CATEGORIES.find(([re]) => re.test(t)); return c ? c[1] : ""; }   // same query twice = no second request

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
export async function searchPlaces(text, signal, { submit = false, near = null } = {}) {
  const around = near && isFinite(near[0]) ? near : REGION.center, tag = categoryTag(text);
  const key = (submit ? "!" : "") + text.trim().toLowerCase() + "@" + around.map(x => x.toFixed(1)).join(",");
  if (memo.has(key)) return memo.get(key);
  const [[w, s], [e, n]] = REGION.bounds;
  let out;
  if (!submit) {
    // Stores and chains ("McDonald's", "Safeway") exist in many towns: ask for more, bias to where you are, then sort nearest first.
    const [lon, lat] = around;
    const url = `${PHOTON_URL}?q=${encodeURIComponent(text)}&limit=${tag ? 20 : 15}&lang=en&lat=${lat}&lon=${lon}&bbox=${w},${s},${e},${n}${tag ? "&osm_tag=" + encodeURIComponent(tag) : ""}`;
    out = parsePhoton(await fetchJson(url, { signal }));
  } else {
    const j = await fetchJson(`${NOMINATIM_URL}?format=jsonv2&limit=6&countrycodes=us&bounded=1&viewbox=${w},${n},${e},${s}&q=${encodeURIComponent(text)}`, { signal });
    out = j.map(p => ({ name: p.display_name, lngLat: [+p.lon, +p.lat] }));
  }
  out.forEach(p => { p.dist = haversine(around, p.lngLat); });
  out.sort((a, b) => a.dist - b.dist);
  out = out.slice(0, 8);
  memo.set(key, out);
  return out;
}
