// Wildfires from NIFC's public WFIGS service (the same national data many fire apps use). No key needed.
// Incident points plus mapped perimeters for Oregon. Prescribed burns are included and labeled.
import { fetchJson, cacheGet, cacheSet } from "./net.js";

const BASE = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/";
const BBOX = "-124.7,41.9,-116.4,46.4";   // Oregon
const common = `where=1%3D1&geometry=${BBOX}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&f=geojson`;
export const FIRE_URL = BASE + "WFIGS_Incident_Locations_Current/FeatureServer/0/query?" + common +
  "&outFields=IncidentName,IncidentTypeCategory,IncidentSize,PercentContained,FireDiscoveryDateTime,POOCounty,IncidentShortDescription,FireCause,ModifiedOnDateTime";
export const PERIM_URL = BASE + "WFIGS_Interagency_Perimeters_Current/FeatureServer/0/query?" + common +
  "&outFields=poly_IncidentName,attr_PercentContained,poly_GISAcres&maxAllowableOffset=0.002&geometryPrecision=4";

const title = t => String(t || "Unnamed fire").toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\bRx\b/, "RX");

// GeoJSON from WFIGS -> [{ id, name, kind: "wf"|"rx", acres, contained, county, since, note, cause, lon, lat }]
// Fires that are 100% contained are dropped. Prescribed burns are kept (they make smoke) but marked.
export function normalizeFires(j) {
  const out = [];
  ((j && j.features) || []).forEach((f, i) => {
    const p = f.properties || {}, c = f.geometry && f.geometry.coordinates;
    if (!c || typeof c[0] !== "number") return;
    const cat = String(p.IncidentTypeCategory || "").toUpperCase();
    if (cat && cat !== "WF" && cat !== "RX") return;
    const contained = typeof p.PercentContained === "number" ? p.PercentContained : null;
    if (contained !== null && contained >= 100) return;
    out.push({
      id: "f" + i, kind: cat === "RX" ? "rx" : "wf", name: title(p.IncidentName),
      acres: typeof p.IncidentSize === "number" ? Math.round(p.IncidentSize) : null, contained,
      county: p.POOCounty || "", since: p.FireDiscoveryDateTime || null, note: p.IncidentShortDescription || "", cause: p.FireCause || "",
      lon: +c[0].toFixed(4), lat: +c[1].toFixed(4)
    });
  });
  return out;
}
export const fireGeoJson = list => ({ type: "FeatureCollection", features: list.map(f => ({ type: "Feature", properties: { ...f, size: f.acres || 0 }, geometry: { type: "Point", coordinates: [f.lon, f.lat] } })) });

// Rough fire radius in meters from its size, for "is this near my route".
export const fireRadius = f => f.acres ? Math.sqrt(f.acres * 4046.86 / Math.PI) : 0;

export async function loadFires() {
  const hit = cacheGet("fires", 20 * 60000); if (hit) return hit;
  const [inc, per] = await Promise.all([fetchJson(FIRE_URL, { timeout: 20000 }), fetchJson(PERIM_URL, { timeout: 25000 }).catch(() => ({ type: "FeatureCollection", features: [] }))]);
  const perims = { type: "FeatureCollection", features: ((per && per.features) || []).filter(f => f.geometry).map(f => ({ type: "Feature", properties: { name: title(f.properties.poly_IncidentName) }, geometry: f.geometry })).slice(0, 150) };
  const res = { list: normalizeFires(inc), perims };
  cacheSet("fires", res); return res;
}
