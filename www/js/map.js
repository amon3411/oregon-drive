import { REGION, PAN_PAD, MAP_STYLE, OSM_STYLE } from "./config.js";

export let map;
const EMPTY = { type: "FeatureCollection", features: [] };

// Use the vector basemap if it answers quickly, otherwise plain OSM raster tiles.
async function pickStyle() {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch(MAP_STYLE, { signal: ctl.signal });
    clearTimeout(t);
    if (r.ok) return MAP_STYLE;
  } catch (e) { /* fall through */ }
  return OSM_STYLE;
}

export async function createMap({ onIncidentClick, onCameraClick, onMapClick }) {
  const [[w, s], [e, n]] = REGION.bounds;
  map = new maplibregl.Map({
    container: "map",
    style: await pickStyle(),
    center: REGION.center,
    zoom: REGION.zoom,
    maxBounds: [[w - PAN_PAD, s - PAN_PAD], [e + PAN_PAD, n + PAN_PAD]],
    attributionControl: { compact: true }
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");

  await new Promise(res => map.on("load", res));

  map.addSource("nws", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "nws-fill", type: "fill", source: "nws", paint: { "fill-color": "#ff9f1c", "fill-opacity": 0.18 } });
  map.addLayer({ id: "nws-line", type: "line", source: "nws", paint: { "line-color": "#ff9f1c", "line-width": 1.5 } });

  map.addSource("route", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "route-casing", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#0b3a66", "line-width": 9 } });
  map.addLayer({ id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#3ea6ff", "line-width": 5 } });

  map.addSource("inc", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "inc", type: "circle", source: "inc", paint: {
    "circle-radius": 8, "circle-stroke-color": "#fff", "circle-stroke-width": 2,
    "circle-color": ["case", ["==", ["get", "kind"], "closure"], "#ff4d4d", "#ff9f1c"] } });

  map.addSource("cam", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "cam", type: "circle", source: "cam", minzoom: 8, paint: {
    "circle-radius": 6, "circle-color": "#6b7a89", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });

  map.addSource("dest", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "dest", type: "circle", source: "dest", paint: { "circle-radius": 9, "circle-color": "#3ea6ff", "circle-stroke-color": "#fff", "circle-stroke-width": 3 } });

  map.on("click", "inc", ev => onIncidentClick(ev.features[0].properties, ev.lngLat));
  map.on("click", "cam", ev => onCameraClick(ev.features[0].properties, ev.lngLat));
  map.on("click", ev => {
    if (map.queryRenderedFeatures(ev.point, { layers: ["inc", "cam"] }).length) return;
    onMapClick([ev.lngLat.lng, ev.lngLat.lat]);
  });
  return map;
}

export const setData = (id, data) => { const s = map && map.getSource(id); if (s) s.setData(data || EMPTY); };
export const point = lngLat => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: lngLat } });
export const incidentsGeoJson = list => ({
  type: "FeatureCollection",
  features: list.map(x => ({ type: "Feature", properties: x, geometry: { type: "Point", coordinates: [x.lon, x.lat] } }))
});
export const camerasGeoJson = incidentsGeoJson;   // same shape: records with lat/lon
