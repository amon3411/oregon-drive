// Small localStorage wrapper. Storage can throw or come back empty in some WebViews, so every call is guarded.
export const store = {
  get(k) { try { return localStorage.getItem(k) || ""; } catch (e) { return ""; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }
};

// Shared runtime state.
export const state = {
  incidents: [],   // { id, lat, lon, title, detail, kind }
  cameras: [],     // { id, name, route, milepoint, url, lat, lon }
  fires: [],       // wildfires (NIFC)
  rwis: [],        // road weather stations
  reports: [],     // road condition and chain reports
  dms: [],         // message signs
  nws: [],         // { id, headline, severity, area }
  dest: null,      // { lngLat, name }
  routes: null,    // ranked route options
  routeIdx: 0,
  speed: 0,        // m/s from GPS
  heading: null,
  route: null,     // OSRM route object
  userPos: null,   // [lon, lat]
  navOn: false,
  stepIdx: 0
};
