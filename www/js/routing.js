import { OSRM_URL } from "./config.js";
import { haversine } from "./util.js";
import { fetchJson } from "./net.js";

// Driving route from the public OSRM demo server. Swap for a self-hosted router before wider use.
export async function fetchRoute(from, to) {
  const url = `${OSRM_URL}${from[0]},${from[1]};${to[0]},${to[1]}?overview=full&geometries=geojson&steps=true&alternatives=false`;
  const j = await fetchJson(url, { timeout: 20000 });
  if (!j.routes || !j.routes.length) throw new Error("No route found");
  return j.routes[0];
}

// Spoken/written text for one OSRM step.
export function instruction(step) {
  const m = step.maneuver, onto = step.name ? ` onto ${step.name}` : "", mod = m.modifier || "";
  switch (m.type) {
    case "depart": return `Head ${step.name ? "on " + step.name : "out"}`;
    case "arrive": return "You have arrived";
    case "roundabout": case "rotary": return `Enter the roundabout and take exit ${m.exit || ""}${onto}`;
    case "continue": return `Continue ${mod || "straight"}${onto}`;
    case "merge": return `Merge ${mod}${onto}`;
    case "on ramp": case "off ramp": return `Take the ramp ${mod}${onto}`;
    case "fork": return `Keep ${mod}${onto}`;
    default: return `Turn ${mod}${onto}`.replace("Turn straight", "Continue straight");
  }
}

// TripCheck incidents within `meters` of the route line.
export function incidentsNearRoute(route, incidents, meters = 500) {
  if (!route) return [];
  const all = route.geometry.coordinates, pts = all.filter((_, i) => i % 5 === 0).concat([all[all.length - 1]]);
  return incidents.filter(x => pts.some(p => haversine(p, [x.lon, x.lat]) < meters));
}

// Distance in meters from a point to the nearest vertex of the route (OSRM vertices are dense enough for this).
export function distToRoute(route, pos) {
  let best = Infinity;
  for (const c of route.geometry.coordinates) { const d = haversine(pos, c); if (d < best) best = d; }
  return best;
}
