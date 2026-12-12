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

// Up to 3 alternatives in one request. The public demo may return fewer.
export async function fetchRoutes(from, to) {
  const url = `${OSRM_URL}${from[0]},${from[1]};${to[0]},${to[1]}?overview=full&geometries=geojson&steps=true&alternatives=3`;
  const j = await fetchJson(url, { timeout: 25000 });
  if (!j.routes || !j.routes.length) throw new Error("No route found");
  return j.routes;
}

// "Smart" score: drive time in minutes plus an allowance for what live data says is on the way.
// A closure is treated as a route you should not take; the rest add minutes of delay or risk.
export function scoreRoute(route, ctx) {
  const near = (list, m) => incidentsNearRoute(route, list, m);
  const inc = near(ctx.incidents, 500), n = k => inc.filter(x => x.kind === k).length;
  const closure = n("closure") > 0, crash = n("crash"), work = n("work"), wx = n("weather");
  const other = inc.length - (closure ? n("closure") : 0) - crash - work - wx;
  const icy = near(ctx.rwis.filter(s => s.icy), 3000).length;
  const chains = near(ctx.reports.filter(s => s.chains), 4000).length > 0;
  const penaltyMin = (closure ? 180 : 0) + Math.min(crash, 3) * 8 + Math.min(work, 4) * 3 + Math.min(wx, 3) * 2 +
    Math.min(icy, 3) * 4 + (chains ? 20 : 0) + Math.min(Math.max(other, 0), 5);
  return { closure, crash, work, wx, icy, chains, incidents: inc.length, penaltyMin, total: route.duration / 60 + penaltyMin };
}

// Best first (lowest total), each flagged if it is also the quickest by drive time alone.
export function rankRoutes(routes, ctx) {
  const scored = routes.map(route => ({ route, ...scoreRoute(route, ctx) }));
  const quickest = Math.min(...routes.map(x => x.duration));
  scored.forEach(s => { s.fastest = s.route.duration === quickest; });
  return scored.sort((a, b) => a.total - b.total);
}

// Spoken/written text for one OSRM step.
export function instruction(step) {
  const m = step.maneuver, onto = step.name ? ` onto ${step.name}` : "", mod = m.modifier || "";
  switch (m.type) {
    case "depart": return `Head ${step.name ? "on " + step.name : "out"}`;
    case "arrive": return "Arrive at your destination";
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

// Incidents ahead of the driver on the route: [{inc, dist}] with dist in meters along the route, nearest first.
export function hazardsAhead(route, pos, incidents, maxM = 12000, nearM = 300) {
  if (!route || !pos) return [];
  const c = route.geometry.coordinates;
  let ui = 0, bd = Infinity;
  for (let i = 0; i < c.length; i++) { const d = haversine(pos, c[i]); if (d < bd) { bd = d; ui = i; } }
  const cum = [0]; for (let i = ui + 1; i < c.length; i++) cum.push(cum[cum.length - 1] + haversine(c[i - 1], c[i]));
  const out = [];
  for (const x of incidents) {
    for (let i = ui; i < c.length; i += 3) {
      const along = cum[i - ui];
      if (along > maxM) break;
      if (haversine(c[i], [x.lon, x.lat]) < nearM) { out.push({ inc: x, dist: along }); break; }
    }
  }
  return out.sort((a, b) => a.dist - b.dist);
}

// ---- snapping the GPS fix onto the route line ----
function cumulative(route) {
  if (route._cum) return route._cum;
  const c = route.geometry.coordinates, cum = [0];
  for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + haversine(c[i - 1], c[i]));
  route._cum = cum; route._scale = route.distance / Math.max(cum[cum.length - 1], 1);
  return cum;
}
export function bearingDeg(a, b) {
  const t = Math.PI / 180, dl = (b[0] - a[0]) * t, y = Math.sin(dl) * Math.cos(b[1] * t),
    x = Math.cos(a[1] * t) * Math.sin(b[1] * t) - Math.sin(a[1] * t) * Math.cos(b[1] * t) * Math.cos(dl);
  return (Math.atan2(y, x) / t + 360) % 360;
}
// Nearest point on the route line. Searches ahead of the last known segment first (so loops and
// out-and-backs don't snap to the wrong pass); falls back to the whole line.
// Returns { point, idx, along (m driven, matched to route.distance), dist (m off the line), bearing (road direction) }.
export function snapToRoute(route, pos, hint = 0) {
  const c = route.geometry.coordinates, cum = cumulative(route), k = Math.cos(pos[1] * Math.PI / 180);
  const best = (from, to) => {
    let b = null;
    for (let i = Math.max(0, from); i < Math.min(c.length - 1, to); i++) {
      const ax = c[i][0] * k, ay = c[i][1], bx = c[i + 1][0] * k, by = c[i + 1][1], px = pos[0] * k, py = pos[1];
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
      const pt = [c[i][0] + (c[i + 1][0] - c[i][0]) * t, c[i][1] + (c[i + 1][1] - c[i][1]) * t];
      const d = haversine(pos, pt);
      if (!b || d < b.dist) b = { point: pt, idx: i, t, dist: d };
    }
    return b;
  };
  let b = best(hint - 3, hint + 250);
  if (!b || b.dist > 80) { const g = best(0, c.length - 1); if (g && (!b || g.dist < b.dist - 30)) b = g; }
  if (!b) return null;
  const seg = haversine(c[b.idx], c[b.idx + 1]);
  b.along = (cum[b.idx] + seg * b.t) * route._scale;
  // direction of the road a little ahead of the car, smoother than a single short segment
  const ahead = c[Math.min(c.length - 1, b.idx + 4)];
  b.bearing = bearingDeg(b.point, ahead === b.point ? c[c.length - 1] : ahead);
  return b;
}
