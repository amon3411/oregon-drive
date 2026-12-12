// Everything you are likely to tweak lives here.

// Service area. Widen this box (west/south/east/north) to expand the app.
export const REGION = {
  name: "Bend, Eugene and Newport",
  bounds: [[-124.4, 43.55], [-120.6, 45.15]],   // [west, south], [east, north]
  center: [-122.7, 44.35],
  zoom: 7.4
};

// Pan limit: the service area plus a margin.
export const PAN_PAD = 0.6;

// Free vector basemap, no API key. Falls back to plain OpenStreetMap tiles if it can't be reached.
export const MAP_STYLE = "https://tiles.openfreemap.org/styles/liberty";
export const MAP_STYLE_DARK = "https://tiles.openfreemap.org/styles/dark";   // used when the phone is in dark mode
export const OSM_STYLE = {
  version: 8,
  sources: { osm: { type: "raster", tileSize: 256, maxzoom: 19, tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], attribution: "© OpenStreetMap contributors" } },
  layers: [{ id: "osm", type: "raster", source: "osm" }]
};

export const TC_BASE = "https://api.odot.state.or.us/tripcheck/";
// How often to refresh (only while the app is on screen) and how long cached data is trusted.
export const POLL = { incidents: 120000, nws: 600000 };
export const CACHE_TTL = { incidents: 30 * 60000, cameras: 24 * 3600000 };
export const OSRM_URL = "https://router.project-osrm.org/route/v1/driving/";   // public demo server, testing only
// Tried in order; if one refuses or fails, the next is used (the last one that worked is tried first next time).
export const OSRM_URLS = [OSRM_URL, "https://routing.openstreetmap.de/routed-car/route/v1/driving/"];
export const PHOTON_URL = "https://photon.komoot.io/api/";            // free search-as-you-type (fair use)
export const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
export const NWS_ALERTS_URL = "https://api.weather.gov/alerts/active?area=OR&status=actual";

// Quick destinations along the Bend to Newport corridor (US-20 / OR-126 / OR-22).
export const QUICK = [
  { name: "Newport",      lngLat: [-124.0535, 44.6368] },
  { name: "Bend",         lngLat: [-121.3153, 44.0582] },
  { name: "Sisters",      lngLat: [-121.5492, 44.2910] },
  { name: "Santiam Pass", lngLat: [-121.8667, 44.4254] },
  { name: "Corvallis",    lngLat: [-123.2620, 44.5646] },
  { name: "Eugene",       lngLat: [-123.0868, 44.0521] }
];

// Mountain passes shown on the Alerts tab. Add more as the service area grows.
export const PASSES = [
  { name: "Santiam Pass (US-20)", lngLat: [-121.8667, 44.4254] },
  { name: "Willamette Pass (OR-58)", lngLat: [-122.0390, 43.5940] },
  { name: "Sisters", lngLat: [-121.5492, 44.2910] }
];
export const POLL2 = { rwis: 300000, dms: 300000 };
