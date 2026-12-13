import { OSRM_URLS } from "./config.js";
import { haversine } from "./util.js";
import { fetchJson } from "./net.js";

let preferred = 0;
// Ask the routing servers in turn. A server that errors (403, timeout, bad reply) is skipped; the last good one is tried first.
async function osrm(path, query, timeout) {
  let err; const tried = [];
  // OSM-run servers refuse anonymous clients; the Android HTTP stack sends a generic agent, so identify the app.
  const headers = { "User-Agent": "Wayfare/0.2 (+https://github.com/amon3411/oregon-drive)" };
  for (let n = 0; n < OSRM_URLS.length; n++) {
    const k = (preferred + n) % OSRM_URLS.length;
    try {
      const j = await fetchJson(`${OSRM_URLS[k]}${path}${query}`, { timeout, headers });
      if (j && j.routes && j.routes.length) { preferred = k; return j; }
      err = err || new Error(j && j.code === "NoRoute" ? "No route found" : "No route found");
    } catch (e) { err = e; tried.push(`${new URL(OSRM_URLS[k]).hostname}: ${e.status ? "HTTP " + e.status : e.message}`); }
  }
  const status = err && err.status;
  throw status ? new Error(`The routing service refused the request (HTTP ${status}). Try again in a minute. [${tried.join("; ")}]`) : err || new Error("No route found");
}
const pathOf = (pts) => pts.map(c => `${c[0]},${c[1]}`).join(";");

export async function fetchRoute(from, to) {
  const j = await osrm(pathOf([from, to]), "?overview=full&geometries=geojson&steps=true&alternatives=false", 20000);
  return j.routes[0];
}

export const excludeParam = avoid => { const l = []; if (avoid && avoid.highways) l.push("motorway"); if (avoid && avoid.tolls) l.push("toll"); if (avoid && avoid.ferries) l.push("ferry"); return l.length ? `&exclude=${l.join(",")}` : ""; };
// Up to 3 alternatives in one request. `avoid` = { highways, tolls, ferries }. If no server can honour an exclusion, the plain route is returned with `.ignoredAvoid` set.
export async function fetchRoutes(from, to, stops = [], avoid = null) {
  const path = pathOf([from, ...stops, to]), base = `?overview=full&geometries=geojson&steps=true&alternatives=${stops.length ? 0 : 3}`;
  const ex = excludeParam(avoid);
  let j, ignored = false;
  try { j = await osrm(path, base + ex, 25000); }
  catch (e) { if (!ex) throw e; ignored = true; j = await osrm(path, base, 25000); }
  const out = j.routes.map(mergeLegs); out.ignoredAvoid = ignored; return out;
}

// A trip with stops comes back as one leg per stop. Join them into a single leg of steps so navigation works unchanged;
// the "arrive" step at each stop is kept as a "waypoint" so the turn card can say you have reached the stop.
export function mergeLegs(route) {
  if (!route.legs || route.legs.length < 2) return route;
  const last = route.legs.length - 1, steps = [];
  route.legs.forEach((leg, k) => leg.steps.forEach(st => {
    if (st.maneuver.type === "arrive" && k < last) steps.push({ ...st, maneuver: { ...st.maneuver, type: "waypoint" }, stop: k + 1 });
    else if (!(st.maneuver.type === "depart" && k > 0 && st.distance === 0)) steps.push(st);
  }));
  return { ...route, legs: [{ ...route.legs[0], steps, distance: route.distance, duration: route.duration }] };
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
  const fire = (ctx.fires || []).filter(f => f.kind === "wf" && incidentsNearRoute(route, [f], 3000 + (f.radius || 0)).length).length;
  const penaltyMin = fire * 15 + (closure ? 180 : 0) + Math.min(crash, 3) * 8 + Math.min(work, 4) * 3 + Math.min(wx, 3) * 2 +
    Math.min(icy, 3) * 4 + (chains ? 20 : 0) + Math.min(Math.max(other, 0), 5);
  const danger = dangerRating({ fire, closure, crash, work, wx, icy, chains, other: Math.max(other, 0) });
  return { fire, closure, crash, work, wx, icy, chains, incidents: inc.length, penaltyMin, danger, total: route.duration / 60 + penaltyMin };
}

// Danger rating 0-100 from what live data reports on the route (not a prediction of crashes).
// Returns { score, level: low|moderate|high|severe, label, reasons: [text, ...] } with the biggest contributors first.
export function dangerRating(f) {
  const parts = [
    [f.closure ? 60 : 0, "Road closure"],
    [Math.min(f.fire || 0, 2) * 20, `${f.fire} wildfire${f.fire > 1 ? "s" : ""} near the route`],
    [Math.min(f.crash, 3) * 15, `${f.crash} crash${f.crash > 1 ? "es" : ""}`],
    [f.chains ? 25 : 0, "Chain or traction rules"],
    [Math.min(f.icy, 3) * 8, `Freezing at ${f.icy} station${f.icy > 1 ? "s" : ""}`],
    [Math.min(f.wx, 3) * 6, `${f.wx} weather alert${f.wx > 1 ? "s" : ""}`],
    [Math.min(f.work, 4) * 4, `${f.work} road work zone${f.work > 1 ? "s" : ""}`],
    [Math.min(f.other, 5), "Other incidents"]
  ].filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]);
  const score = Math.min(100, parts.reduce((t, x) => t + x[0], 0));
  const level = score < 10 ? "low" : score < 30 ? "moderate" : score < 60 ? "high" : "severe";
  return { score, level, label: { low: "Low risk", moderate: "Moderate risk", high: "High risk", severe: "Severe risk" }[level], reasons: parts.map(x => x[1]) };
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
    case "waypoint": return `Arrive at stop ${step.stop || ""}`.trim();
    case "roundabout": case "rotary": return `Enter the roundabout and take exit ${m.exit || ""}${onto}`;
    case "continue": return `Continue ${mod || "straight"}${onto}`;
    case "merge": return `Merge ${mod}${onto}`;
    case "on ramp": case "off ramp": return `Take the ramp ${mod}${onto}`;
    case "fork": return `Keep ${mod}${onto}`;
    default: return `Turn ${mod}${onto}`.replace("Turn straight", "Continue straight");
  }
}

// Meters from point p to the segment a-b (flat-earth approximation, fine at road scale).
function distToSegment(p, a, b) {
  const k = Math.cos(p[1] * Math.PI / 180), ax = a[0] * k, bx = b[0] * k, px = p[0] * k;
  const dx = bx - ax, dy = b[1] - a[1], L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (p[1] - a[1]) * dy) / L)) : 0;
  return haversine(p, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
}

// TripCheck incidents within `meters` of the route line (measured to the line, not just its vertices).
export function incidentsNearRoute(route, incidents, meters = 500) {
  if (!route) return [];
  const c = route.geometry.coordinates;
  return incidents.filter(x => {
    const p = [x.lon, x.lat];
    for (let i = 0; i < c.length - 1; i++) {
      if (Math.abs(c[i][1] - p[1]) > 0.02 && Math.abs(c[i + 1][1] - p[1]) > 0.02 && (c[i][1] - p[1]) * (c[i + 1][1] - p[1]) > 0) continue;   // cheap latitude reject
      if (distToSegment(p, c[i], c[i + 1]) < meters) return true;
    }
    return false;
  });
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
  const out = [];
  for (const x of incidents) {
    const p = [x.lon, x.lat]; let along = 0;
    for (let i = ui; i < c.length - 1 && along <= maxM; i++) {
      const seg = haversine(c[i], c[i + 1]);
      if (distToSegment(p, c[i], c[i + 1]) < nearM) { out.push({ inc: x, dist: along + Math.min(seg, haversine(c[i], p)) }); break; }
      along += seg;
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

// Items within `meters` of the route, each with how far along the trip it sits ("at", meters from the start)
// and how far off the line it is ("off"). Nearest the start first.
export function alongRoute(route, items, meters = 500) {
  if (!route) return [];
  const c = route.geometry.coordinates, cum = [0];
  for (let i = 1; i < c.length; i++) cum.push(cum[i - 1] + haversine(c[i - 1], c[i]));
  const out = [];
  for (const it of items) {
    const p = [it.lon, it.lat]; let best = null;
    for (let i = 0; i < c.length - 1; i++) {
      if (Math.abs(c[i][1] - p[1]) > 0.02 && Math.abs(c[i + 1][1] - p[1]) > 0.02 && (c[i][1] - p[1]) * (c[i + 1][1] - p[1]) > 0) continue;
      const d = distToSegment(p, c[i], c[i + 1]);
      if (d < meters && (!best || d < best.off)) best = { item: it, off: d, at: cum[i] + Math.min(haversine(c[i], c[i + 1]), haversine(c[i], p)) };
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => a.at - b.at);
}
