import { tcFetch, withBounds } from "./tripcheck.js";
import { cacheGet, cacheSet } from "./net.js";

// Road weather stations (RWIS v2), message signs (DMS) and road condition reports (RW/Reports).
// Field names and units follow the TripCheck API v1 spec. Inventory lists change about daily, so they are cached 24 h.

const C2F = c => Math.round(c / 10 * 9 / 5 + 32);          // API gives tenths of degrees C
const valid = (v, bad) => v !== null && v !== undefined && v !== "" && Number(v) !== bad;

async function inventory(key, path) {
  const hit = cacheGet(key, 24 * 3600000);
  if (hit) return hit;
  const raw = await tcFetch(withBounds(path));
  cacheSet(key, raw);
  return raw;
}

// ---- RWIS ----
export function normalizeRwis(inv, stat) {
  const by = {};
  ((stat && stat.WeatherStations) || []).forEach(w => {
    const rw = w.RoadWeather || {}, sc = w.SurfaceCondition || {};
    const temps = (sc["surface-temperatures"] || []).map(s => s["surface-temperature"]).filter(v => valid(v, 1001));
    by[String(w["station-id"])] = {
      air: valid(rw["air-temperature"], 1001) ? C2F(rw["air-temperature"]) : null,
      surface: temps.length ? C2F(Math.min(...temps)) : null,                                   // coldest sensor
      windMph: valid(rw["avg-wind-speed"], 65535) ? Math.round(rw["avg-wind-speed"] / 10 * 2.23694) : null,
      gustMph: valid(rw["avg-wind-gust-speed"], 65535) ? Math.round(rw["avg-wind-gust-speed"] / 10 * 2.23694) : null,
      visMi: valid(rw.visibility, 1000001) ? +(rw.visibility / 10 / 1609.344).toFixed(1) : null, // tenth-meters
      precip: rw["precip-situation"] && rw["precip-situation"] !== "unknown" ? String(rw["precip-situation"]) : "",
      friction: valid(sc["mobile-friction"], 101) ? sc["mobile-friction"] : null
    };
  });
  const out = [];
  ((inv && inv["ess-site-list"]) || []).forEach(s => {
    const lat = parseFloat(s.latitude), lon = parseFloat(s.longitude);
    if (!isFinite(lat) || !isFinite(lon)) return;
    const st = by[String(s["station-id"])] || {};
    const cold = st.surface ?? st.air ?? null;
    out.push({
      id: String(s["station-id"]), lat, lon, kind: "rwis",
      name: s["station-name"] || "Road weather station", route: s["route-id"] || "",
      air: st.air ?? null, surface: st.surface ?? null, windMph: st.windMph ?? null, gustMph: st.gustMph ?? null,
      visMi: st.visMi ?? null, precip: st.precip || "", friction: st.friction ?? null,
      icy: cold !== null && cold <= 34
    });
  });
  return out;
}
export async function loadRwis() {
  const [inv, stat] = await Promise.all([inventory("inv:rwis2", "v2/Rwis/Inventory"), tcFetch(withBounds("v2/Rwis/Status"))]);
  return { debug: { stations: (inv["ess-site-list"] || []).length, status: (stat.WeatherStations || []).length, sample: (stat.WeatherStations || [])[0] }, list: normalizeRwis(inv, stat) };
}

// ---- Message signs ----
export function normalizeDms(inv, stat) {
  const msg = {}, phases = {};
  ((stat && stat.dmsItems) || []).forEach(d => {
    const m = d.dmsCurrentMessage || {};
    const lines = ["phase1Line1", "phase1Line2", "phase1Line3", "phase2Line1", "phase2Line2", "phase2Line3"].map(k => (m[k] || "").trim()).filter(Boolean);
    msg[String(d["device-id"])] = [...new Set(lines)].join(" / ");
    // Lines of one phase read as one sentence; a sign usually alternates between two phases.
    const phase = n => ["Line1", "Line2", "Line3"].map(k => (m[`phase${n}${k}`] || "").trim()).filter(Boolean).join(" ");
    phases[String(d["device-id"])] = [...new Set([phase(1), phase(2)].filter(Boolean))];
  });
  const out = [];
  ((inv && inv["dms-inventory-items"]) || []).forEach(d => {
    const lat = parseFloat(d.latitude), lon = parseFloat(d.longitude);
    if (!isFinite(lat) || !isFinite(lon)) return;
    out.push({ id: String(d["device-id"]), lat, lon, kind: "dms", name: d["device-name"] || "Message sign", route: d["route-id"] || "", msg: msg[String(d["device-id"])] || "", phases: phases[String(d["device-id"])] || [] });
  });
  return out;
}
export async function loadDms() {
  const [inv, stat] = await Promise.all([inventory("inv:dms1", "Dms/Inventory"), tcFetch(withBounds("Dms/Status"))]);
  return { debug: { signs: (inv["dms-inventory-items"] || []).length, status: (stat.dmsItems || []).length, sample: (stat.dmsItems || [])[0] }, list: normalizeDms(inv, stat) };
}

// ---- Road condition reports: road state, weather, chain / traction rules ----
export function normalizeReports(raw, meta) {
  const m = (meta && meta["road-weather-items"]) || {};
  const name = (list, idKey, descKey, id) => { const x = (list || []).find(e => String(e[idKey]) === String(id)); return x ? x[descKey] : ""; };
  const out = [];
  ((raw && raw["road-weather-reports"]) || []).forEach((r, i) => {
    const loc = r.location || {}, st = loc["start-location"] || {};
    const lat = parseFloat(st["start-lat"]), lon = parseFloat(st["start-long"]);
    if (!isFinite(lat) || !isFinite(lon)) return;
    const road = name(m["road-condition-list"], "road-cond-id", "road-cond-desc", (r["road-conditions"] || {})["road-cond-id"]);
    const wx = name(m["weather-condition-list"], "weather-id", "weather-desc", (r["weather-conditions"] || {})["weather-id"]);
    const drv = name(m["driving-restriction-list"], "restriction-id", "restriction-desc", (r["driving-restriction"] || {})["restriction-id"]);
    const cv = name(m["commercial-vehicle-restriction-list"], "restriction-id", "restriction-desc", (r["commercial-vehicle-restriction"] || {})["restriction-id"]);
    const rules = [drv, cv].filter(Boolean);
    out.push({
      id: String(r["station-id"] || i), lat, lon, kind: "rw",
      name: loc["location-name"] || "Road report", route: loc["route-id"] || "",
      road, wx, rules, comments: r.comments || "",
      snowIn: typeof r["adjacent-snow-depth"] === "number" ? r["adjacent-snow-depth"] : null,
      chains: rules.some(x => /chain|traction|tire/i.test(x))
    });
  });
  return out;
}
export async function loadReports() {
  const [raw, meta] = await Promise.all([tcFetch(withBounds("RW/Reports")), inventory("meta:rw", "RW/Metadata")]);
  return { list: normalizeReports(raw, meta), debug: { reports: (raw["road-weather-reports"] || []).length } };
}

export function describeRwis(s) {
  const bits = [];
  if (s.surface !== null) bits.push(`road ${s.surface}°F`);
  if (s.air !== null) bits.push(`air ${s.air}°F`);
  if (s.precip) bits.push(s.precip.toLowerCase());
  if (s.windMph !== null) bits.push(`wind ${s.windMph} mph`);
  if (s.visMi !== null && s.visMi < 3) bits.push(`visibility ${s.visMi} mi`);
  return bits.join(" · ") || "No readings";
}
export const clean = t => String(t || "").replace(/<[^>]*>?/g, " ").replace(/\s+/g, " ").trim();   // some ODOT texts carry stray "<...>" markup
export function describeReport(r) {
  return [r.road, r.wx, ...r.rules, r.snowIn ? `${r.snowIn} in snow` : ""].map(clean).filter(Boolean).join(" · ") || "No details";
}

// ---- Readable text for signs and reports ----
// Signs are ALL CAPS fragments ("CHAINS / REQUIRED / US 20"). Show them as ordinary sentences, keeping road names and units readable.
export function sentence(t) {
  const x = clean(t).toLowerCase()
    .replace(/\b(us|or|i)[- ]?(\d+)\b/g, (_, a, n) => `${a.toUpperCase()}-${n}`)
    .replace(/\b(gvw|odot|dmv|rv|ev|hov)\b/g, w => w.toUpperCase())
    .replace(/\b(mph|mi)\b/g, "$1")
    .replace(/\bw\/\b/g, "with");
  return x.replace(/(^|[.!?]\s+)([a-z])/g, (_, a, c) => a + c.toUpperCase());
}
export function signLines(sign) {
  const list = sign && sign.phases && sign.phases.length ? sign.phases : String((sign && sign.msg) || "").split(" / ");
  return list.map(sentence).filter(Boolean);
}
// Label / value rows for a road station reading.
export function rwisFacts(s) {
  const f = [];
  if (s.surface !== null) f.push(["Road surface", `${s.surface}°F`]);
  if (s.air !== null) f.push(["Air", `${s.air}°F`]);
  if (s.precip) f.push(["Precipitation", sentence(s.precip)]);
  if (s.windMph !== null) f.push(["Wind", `${s.windMph} mph`]);
  if (s.visMi !== null) f.push(["Visibility", `${s.visMi} mi`]);
  return f;
}
// Label / value rows for a road condition report: what the road is like, the weather, and the rules.
export function reportFacts(r) {
  const f = [];
  if (r.road) f.push(["Road", sentence(r.road)]);
  const wx = [r.wx && sentence(r.wx), r.snowIn ? `${r.snowIn} in of snow` : ""].filter(Boolean).join(" · ");
  if (wx) f.push(["Weather", wx]);
  r.rules.map(clean).filter(Boolean).forEach((x, i) => f.push([i ? "" : "Rules", x]));
  return f;
}
export const factRows = facts => facts.map(([k, v]) => `<div class="fr"><span>${k}</span><b>${v}</b></div>`).join("");
