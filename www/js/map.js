import { REGION, PAN_PAD, MAP_STYLE, MAP_STYLE_DARK, OSM_STYLE } from "./config.js";

export let map;
const EMPTY = { type: "FeatureCollection", features: [] };
const dark = () => window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
const last = {};   // last data sent per source, so unchanged refreshes cost nothing

export async function createMap({ onIncidentClick, onCameraClick, onStationClick, onRouteClick, onMapClick, onPoiClick, onFoundClick }) {
  const [[w, s], [e, n]] = REGION.bounds;
  map = new maplibregl.Map({
    container: "map",
    style: dark() ? MAP_STYLE_DARK : MAP_STYLE,          // no pre-flight request: errors fall back below
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2),   // cap GPU work on very dense screens
    fadeDuration: 100, refreshExpiredTiles: false,
    center: REGION.center,
    zoom: REGION.zoom,
    maxBounds: [[w - PAN_PAD, s - PAN_PAD], [e + PAN_PAD, n + PAN_PAD]],
    attributionControl: { compact: true },
    crossSourceCollisions: false      // less label work on a phone
  });

  // Wait for the map to be usable. If the vector style can't be fetched, switch to plain OpenStreetMap tiles.
  await new Promise(res => {
    let fell = false;
    map.on("load", res);
    map.on("error", e => {
      if (fell || map.loaded() || e.sourceId) return;      // tile errors carry a sourceId: ignore those
      fell = true; map.setStyle(OSM_STYLE); map.once("style.load", res);
    });
  });

  map.addSource("nws", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "nws-fill", type: "fill", source: "nws", paint: { "fill-color": "#e37400", "fill-opacity": 0.16 } });
  map.addLayer({ id: "nws-line", type: "line", source: "nws", paint: { "line-color": "#e37400", "line-width": 1.5 } });

  map.addSource("routealt", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "routealt", type: "line", source: "routealt", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#9aa0a6", "line-width": 6 } });
  map.addLayer({ id: "routealt-hit", type: "line", source: "routealt", paint: { "line-color": "#000", "line-opacity": 0.01, "line-width": 26 } });

  map.addSource("route", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "route-casing", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#174ea6", "line-width": 10 } });
  map.addLayer({ id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#1a73e8", "line-width": 6 } });

  map.addSource("cam", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "cam", type: "circle", source: "cam", minzoom: 8, paint: {
    "circle-radius": 5.5, "circle-color": "#5f6368", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });

  map.addSource("rwis", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "rwis", type: "circle", source: "rwis", minzoom: 7, paint: {
    "circle-radius": 7, "circle-stroke-color": "#fff", "circle-stroke-width": 2,
    "circle-color": ["case", ["get", "icy"], "#00b0ff", "#34a853"] } });

  map.addSource("dms", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "dms", type: "circle", source: "dms", minzoom: 8, paint: {
    "circle-radius": 6, "circle-color": "#202124", "circle-stroke-color": "#fdd663", "circle-stroke-width": 2.5 } });

  map.addSource("inc", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "inc", type: "circle", source: "inc", paint: {
    "circle-radius": 8, "circle-stroke-color": "#fff", "circle-stroke-width": 2.5,
    "circle-color": ["match", ["get", "kind"], "closure", "#d93025", "crash", "#c5221f", "police", "#1a73e8", "weather", "#7b1fa2", "work", "#f9ab00", "#e37400"] } });

  map.addSource("poi", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "poi", type: "circle", source: "poi", minzoom: 8, paint: {
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 4, 14, 7], "circle-stroke-color": "#fff", "circle-stroke-width": 2,
    "circle-color": ["match", ["get", "kind"], "alpr", "#7b1fa2", "speed", "#e8710a", "red", "#c5221f", "fuel", "#188038", "ev", "#1a73e8", "rest", "#5f6368", "#202124"] } });

  map.addSource("found", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "found", type: "circle", source: "found", paint: {
    "circle-radius": 9, "circle-color": "#ea4335", "circle-stroke-color": "#fff", "circle-stroke-width": 3 } });

  map.addSource("dest", { type: "geojson", data: EMPTY });
  map.addLayer({ id: "dest", type: "circle", source: "dest", paint: { "circle-radius": 9, "circle-color": "#d93025", "circle-stroke-color": "#fff", "circle-stroke-width": 3 } });

  map.on("click", "inc", ev => onIncidentClick(ev.features[0].properties, ev.lngLat));
  map.on("click", "cam", ev => onCameraClick(ev.features[0].properties, ev.lngLat));
  map.on("click", "found", ev => onFoundClick && onFoundClick(+ev.features[0].properties.i));
  map.on("click", "poi", ev => onPoiClick && onPoiClick(ev.features[0].properties, ev.lngLat));
  map.on("click", "rwis", ev => onStationClick(ev.features[0].properties, ev.lngLat));
  map.on("click", "dms", ev => onStationClick(ev.features[0].properties, ev.lngLat));
  map.on("click", "routealt-hit", ev => onRouteClick(+ev.features[0].properties.i));
  map.on("click", ev => {
    if (map.queryRenderedFeatures(ev.point, { layers: ["inc", "cam", "rwis", "dms", "poi", "found", "routealt-hit"] }).length) return;
    onMapClick([ev.lngLat.lng, ev.lngLat.lat]);
  });
  return map;
}

export const setData = (id, data) => {
  const s = map && map.getSource(id); if (!s) return;
  const j = JSON.stringify(data || EMPTY);
  if (last[id] === j) return;
  last[id] = j; s.setData(data || EMPTY);
};
export const point = lngLat => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: lngLat } });
// Records with lat/lon become map points (used for both incidents and cameras).
export const incidentsGeoJson = list => ({
  type: "FeatureCollection",
  features: list.map(x => ({ type: "Feature", properties: x, geometry: { type: "Point", coordinates: [x.lon, x.lat] } }))
});
export const camerasGeoJson = incidentsGeoJson;

// Show only these incident kinds on the map.
export const filterIncidents = kinds => { if (map && map.getLayer("inc")) map.setFilter("inc", ["in", ["get", "kind"], ["literal", kinds]]); };
