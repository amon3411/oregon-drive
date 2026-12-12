// Free OpenStreetMap points of interest from Overpass: enforcement cameras (plate readers, speed, red-light),
// fuel, EV chargers, rest areas and railroad crossings. One request for the whole service area, cached for a week.
import { REGION } from "./config.js";
import { fetchJson, cacheGet, cacheSet } from "./net.js";
import { haversine } from "./util.js";

const ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
export const POI_KINDS = {
  flock: { label: "Flock cameras", color: "#d81b60", alert: "Flock plate reader ahead" },
  alpr:  { label: "Plate readers", color: "#7b1fa2", alert: "Plate reader camera ahead" },
  speed: { label: "Speed cameras", color: "#e8710a", alert: "Speed camera ahead" },
  red:   { label: "Red-light cameras", color: "#c5221f", alert: "Red-light camera ahead" },
  fuel:  { label: "Gas", color: "#188038" },
  ev:    { label: "EV charging", color: "#1a73e8" },
  rest:  { label: "Rest areas", color: "#5f6368" },
  xing:  { label: "Rail crossings", color: "#202124", alert: "Railroad crossing ahead" }
};

export function bboxText() { const [[w, s], [e, n]] = REGION.bounds; return `${s},${w},${n},${e}`; }
export function query(bbox = bboxText()) {
  return `[out:json][timeout:90];(
node["highway"="speed_camera"](${bbox});
node["man_made"="surveillance"]["surveillance:type"="ALPR"](${bbox});
node["man_made"="surveillance"]["manufacturer"~"flock",i](${bbox});
node["man_made"="surveillance"]["operator"~"flock",i](${bbox});
node["enforcement"~"traffic_signals|red_light"](${bbox});
nwr["amenity"="fuel"](${bbox});
nwr["amenity"="charging_station"](${bbox});
nwr["highway"~"^(rest_area|services)$"](${bbox});
node["railway"="level_crossing"](${bbox});
);out center tags qt;`;
}

// One OSM element -> { id, kind, lon, lat, name } or null.
export function classifyPoi(el) {
  const t = el.tags || {}, lon = el.lon ?? (el.center && el.center.lon), lat = el.lat ?? (el.center && el.center.lat);
  if (typeof lon !== "number" || typeof lat !== "number") return null;
  let kind = null;
  const maker = [t.manufacturer, t.brand, t.operator, t.name, t["camera:manufacturer"]].filter(Boolean).join(" ");
  const flock = /flock/i.test(maker);
  if (t["surveillance:type"] === "ALPR" || flock) kind = flock ? "flock" : "alpr";
  else if (t.highway === "speed_camera") kind = "speed";
  else if (/traffic_signals|red_light/.test(t.enforcement || "")) kind = "red";
  else if (t.amenity === "fuel") kind = "fuel";
  else if (t.amenity === "charging_station") kind = "ev";
  else if (t.highway === "rest_area" || t.highway === "services") kind = "rest";
  else if (t.railway === "level_crossing") kind = "xing";
  if (!kind) return null;
  const name = t.name || t.brand || t.operator || (kind === "speed" && t.maxspeed ? `Speed camera (${t.maxspeed})` : "");
  const o = { id: el.type[0] + el.id, kind, lon: +lon.toFixed(5), lat: +lat.toFixed(5), name };
  // Details for the popup (only what OpenStreetMap actually has).
  const dir = t["camera:direction"] || t.direction || "", maker2 = t.manufacturer || t["camera:manufacturer"] || "", own = t.operator || "";
  if (dir) o.dir = String(dir);
  if (maker2) o.maker = String(maker2);
  if (own) o.owner = String(own);
  if (t.maxspeed) o.maxspeed = String(t.maxspeed);
  if (t["camera:type"]) o.ctype = String(t["camera:type"]);
  if (t["surveillance"]) o.zone = String(t["surveillance"]);
  if (t.start_date) o.since = String(t.start_date);
  return o;
}
export function parsePois(raw) { return ((raw && raw.elements) || []).map(classifyPoi).filter(Boolean); }

const TTL = 7 * 24 * 3600 * 1000;
export async function loadPois() {
  const hit = cacheGet("pois3", TTL); if (hit) return hit;
  const q = "data=" + encodeURIComponent(query());
  let err;
  for (const ep of ENDPOINTS) {
    try { const list = parsePois(await fetchJson(`${ep}?${q}`, { timeout: 70000 })); cacheSet("pois3", list); return list; }
    catch (e) { err = e; }
  }
  throw err;
}

export const poiGeoJson = (list, kinds) => ({
  type: "FeatureCollection",
  features: list.filter(p => kinds.includes(p.kind)).map(p => ({ type: "Feature", properties: { ...p, label: POI_KINDS[p.kind].label }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } }))
});

// ---- Google-style "search nearby" categories (Overpass, around a point, nearest first) ----
export const CATEGORIES = [
  { id: "food",    label: "Restaurants", title: "Restaurants", sel: '["amenity"~"^(restaurant|fast_food)$"]' },
  { id: "gas",     label: "Gas",         title: "Gas stations", sel: '["amenity"="fuel"]' },
  { id: "coffee",  label: "Coffee",      title: "Coffee shops", sel: '["amenity"="cafe"]' },
  { id: "grocery", label: "Groceries",   title: "Grocery stores", sel: '["shop"~"^(supermarket|convenience)$"]' },
  { id: "hotel",   label: "Hotels",      title: "Hotels", sel: '["tourism"~"^(hotel|motel)$"]' },
  { id: "ev",      label: "EV charging", title: "EV charging", sel: '["amenity"="charging_station"]' },
  { id: "pharm",   label: "Pharmacies",  title: "Pharmacies", sel: '["amenity"="pharmacy"]' },
  { id: "rest",    label: "Rest areas",  title: "Rest areas and restrooms", sel: '["highway"~"^(rest_area|services)$"]' },
  { id: "er",      label: "Hospitals",   title: "Hospitals", sel: '["amenity"="hospital"]' },
  { id: "atm",     label: "ATMs",        title: "ATMs and banks", sel: '["amenity"~"^(atm|bank)$"]' }
];
export const nearbyQuery = (cat, [lon, lat], radius) =>
  `[out:json][timeout:25];nwr${cat.sel}(around:${radius},${lat},${lon});out center tags 120;`;

// One Overpass element -> a result row, or null (no usable position).
export function parseNearby(el, from) {
  const t = el.tags || {}, lon = el.lon ?? (el.center && el.center.lon), lat = el.lat ?? (el.center && el.center.lat);
  if (typeof lon !== "number" || typeof lat !== "number") return null;
  const street = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
  const name = t.name || t.brand || t.operator || "";
  if (!name) return null;
  const hours = t.opening_hours || "";
  return { id: el.type[0] + el.id, name, lngLat: [lon, lat], dist: haversine(from, [lon, lat]),
    addr: [street, t["addr:city"]].filter(Boolean).join(", "), open24: hours === "24/7", hours };
}
const nmemo = new Map();
// Overpass reports overload as a normal 200 reply with a "remark" and no results, so look for it.
export const overpassFailed = j => !j || typeof j !== "object" || !!(j.remark && /error|timed out|out of memory|too busy/i.test(j.remark) && !(j.elements && j.elements.length));
export async function searchNearby(cat, center, signal) {
  const key = cat.id + "@" + center.map(x => x.toFixed(2)).join(",");
  if (nmemo.has(key)) return nmemo.get(key);
  let err, best = [];
  for (const radius of [4000, 12000, 40000]) {          // small ring first (fast in a city), widen if it finds little
    let got = null;
    for (const ep of ENDPOINTS) {
      try {
        const j = await fetchJson(`${ep}?data=${encodeURIComponent(nearbyQuery(cat, center, radius))}`, { timeout: 30000, signal });
        if (overpassFailed(j)) throw new Error("The map data service is busy");
        got = ((j.elements) || []).map(e => parseNearby(e, center)).filter(Boolean).sort((a, b) => a.dist - b.dist);
        break;
      } catch (e) { err = e; if (e.name === "AbortError") throw e; }
    }
    if (!got) continue;
    best = got;
    if (got.length >= 8) break;
  }
  if (!best.length && err) throw err;                   // nothing came back and something failed: say so instead of "nothing found"
  const out = best.slice(0, 30); if (out.length) nmemo.set(key, out); return out;
}

// ---- Search along the route (Google's "Search along the route"): places within ~1.5 km of the line, ordered by how far into the trip they are ----
export function simplifyLine(coords, max = 24) {
  if (coords.length <= max) return coords.slice();
  const out = []; for (let i = 0; i < max; i++) out.push(coords[Math.round(i * (coords.length - 1) / (max - 1))]);
  return out;
}
export const alongQuery = (cat, pts, radius) =>
  `[out:json][timeout:25];nwr${cat.sel}(around:${radius},${pts.map(([lon, lat]) => `${lat.toFixed(5)},${lon.toFixed(5)}`).join(",")});out center tags 120;`;
// Meters from the start of `pts` to the polyline vertex nearest `p`.
export function alongDistance(pts, p) {
  let best = 0, bd = Infinity, run = 0;
  for (let i = 0; i < pts.length; i++) { if (i) run += haversine(pts[i - 1], pts[i]); const d = haversine(pts[i], p); if (d < bd) { bd = d; best = run; } }
  return best;
}
export async function searchAlong(cat, coords, signal) {
  const pts = simplifyLine(coords);
  let err = null;
  for (const ep of ENDPOINTS) {
    try {
      const j = await fetchJson(`${ep}?data=${encodeURIComponent(alongQuery(cat, pts, 1500))}`, { timeout: 30000, signal });
      if (overpassFailed(j)) throw new Error("The map data service is busy");
      return ((j.elements) || []).map(e => parseNearby(e, pts[0])).filter(Boolean).map(r => ({ ...r, dist: alongDistance(pts, r.lngLat) })).sort((a, b) => a.dist - b.dist).slice(0, 30);
    } catch (e) { err = e; if (e.name === "AbortError") throw e; }
  }
  throw err;
}
