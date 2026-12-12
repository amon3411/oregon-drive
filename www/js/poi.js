// Free OpenStreetMap points of interest from Overpass: enforcement cameras (plate readers, speed, red-light),
// fuel, EV chargers, rest areas and railroad crossings. One request for the whole service area, cached for a week.
import { REGION } from "./config.js";
import { fetchJson, cacheGet, cacheSet } from "./net.js";

const ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
export const POI_KINDS = {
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
  if (t["surveillance:type"] === "ALPR") kind = "alpr";
  else if (t.highway === "speed_camera") kind = "speed";
  else if (/traffic_signals|red_light/.test(t.enforcement || "")) kind = "red";
  else if (t.amenity === "fuel") kind = "fuel";
  else if (t.amenity === "charging_station") kind = "ev";
  else if (t.highway === "rest_area" || t.highway === "services") kind = "rest";
  else if (t.railway === "level_crossing") kind = "xing";
  if (!kind) return null;
  const name = t.name || t.brand || t.operator || (kind === "speed" && t.maxspeed ? `Speed camera (${t.maxspeed})` : "");
  return { id: el.type[0] + el.id, kind, lon: +lon.toFixed(5), lat: +lat.toFixed(5), name };
}
export function parsePois(raw) { return ((raw && raw.elements) || []).map(classifyPoi).filter(Boolean); }

const TTL = 7 * 24 * 3600 * 1000;
export async function loadPois() {
  const hit = cacheGet("pois2", TTL); if (hit) return hit;
  const q = "data=" + encodeURIComponent(query());
  let err;
  for (const ep of ENDPOINTS) {
    try { const list = parsePois(await fetchJson(`${ep}?${q}`, { timeout: 70000 })); cacheSet("pois2", list); return list; }
    catch (e) { err = e; }
  }
  throw err;
}

export const poiGeoJson = (list, kinds) => ({
  type: "FeatureCollection",
  features: list.filter(p => kinds.includes(p.kind)).map(p => ({ type: "Feature", properties: { id: p.id, kind: p.kind, name: p.name, label: POI_KINDS[p.kind].label }, geometry: { type: "Point", coordinates: [p.lon, p.lat] } }))
});
