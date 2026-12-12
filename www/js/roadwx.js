import { tcFetch, findRecords } from "./tripcheck.js";
import { cacheGet, cacheSet } from "./net.js";

// Road weather stations (RWIS) and electronic message signs (DMS) from the TripCheck API.
// The guide lists each as an Inventory feed (daily) plus a Status feed (5 min / 1 min), but not the exact URL
// paths or field names, so this tries the likely paths and picks fields by name. Check Settings, Debug.
export const PATHS = {
  rwisInv: ["Rwis/Inventory", "RWIS/Inventory"], rwisStat: ["Rwis/Status", "RWIS/Status"],
  dmsInv: ["Dms/Inventory", "DMS/Inventory"], dmsStat: ["Dms/Status", "DMS/Status"]
};

async function tryPaths(paths) {
  let last;
  for (const p of paths) {
    try { return { path: p, raw: await tcFetch(p) }; }
    catch (e) { last = e; if (e.message === "NO_KEY" || (e.status && e.status !== 404 && e.status !== 400)) throw e; }
  }
  throw last;
}

// Leaf values of a record, keyed by lower-case leaf name (first one wins).
function leaves(rec) {
  const o = {};
  (function walk(v, k) {
    if (v && typeof v === "object") { for (const kk in v) walk(v[kk], kk.toLowerCase()); return; }
    if (v !== null && v !== "" && v !== undefined && !(k in o)) o[k] = v;
  })(rec, "");
  return o;
}
const first = (o, re) => { const k = Object.keys(o).find(k => re.test(k)); return k === undefined ? undefined : o[k]; };
const num = v => { const n = parseFloat(v); return isFinite(n) ? n : null; };

function coords(o) {
  const lat = num(first(o, /^lat/)), lon = num(first(o, /^(lon|lng)/));
  return lat && lon && lat > 30 && lat < 50 && lon < -100 && lon > -130 ? { lat, lon } : null;
}
const idOf = (o, i) => String(first(o, /^(station|site|device|sign|dms|rwis)?[-_ ]?id$/) ?? first(o, /id$/) ?? i);

// Temperature units are not stated in the guide. Use a unit hint if the field name carries one, else assume °F.
function temp(o, re) {
  const k = Object.keys(o).find(k => re.test(k)); if (k === undefined) return null;
  let v = num(o[k]); if (v === null) return null;
  if (/celsius|_c$|\(c\)/.test(k)) v = v * 9 / 5 + 32;
  return Math.round(v);
}

export function normalizeRwis(invRaw, statRaw) {
  const stat = {};
  findRecords(statRaw).forEach((r, i) => {
    const o = leaves(r);
    stat[idOf(o, i)] = {
      air: temp(o, /air.?temp/), surface: temp(o, /(surface|pavement|road).?temp/),
      cond: String(first(o, /(surface|road|pavement).?(cond|status|state)/) ?? ""),
      wind: num(first(o, /(avg|average)?.?wind.?(speed|spd)/)), vis: num(first(o, /visib/)), o
    };
  });
  const out = [];
  findRecords(invRaw).forEach((r, i) => {
    const o = leaves(r), c = coords(o); if (!c) return;
    const id = idOf(o, i), s = stat[id] || {};
    const cold = (s.surface !== null && s.surface !== undefined ? s.surface : s.air);
    out.push({
      id, ...c, name: String(first(o, /name|location|description/) ?? "Road weather station"),
      air: s.air ?? null, surface: s.surface ?? null, cond: s.cond || "", wind: s.wind ?? null,
      icy: cold !== null && cold !== undefined && cold <= 34,
      kind: "rwis"
    });
  });
  return out;
}

export function normalizeDms(invRaw, statRaw) {
  const stat = {};
  findRecords(statRaw).forEach((r, i) => {
    const o = leaves(r);
    const lines = Object.keys(o).filter(k => /(msg|message|line|text|phase)/.test(k) && !/time|id$|status|count|font|color|just|flash|page/.test(k))
      .map(k => String(o[k]).trim()).filter(Boolean);
    stat[idOf(o, i)] = [...new Set(lines)].join(" / ");
  });
  const out = [];
  findRecords(invRaw).forEach((r, i) => {
    const o = leaves(r), c = coords(o); if (!c) return;
    const id = idOf(o, i);
    const msg = stat[id] || "";
    out.push({ id, ...c, name: String(first(o, /name|location|description/) ?? "Message sign"), route: String(first(o, /route|highway/) ?? ""), msg, kind: "dms" });
  });
  return out;
}

async function inventory(key, paths) {
  const hit = cacheGet(key, 24 * 3600000);
  if (hit) return { raw: hit, path: "(cached)" };
  const r = await tryPaths(paths);
  cacheSet(key, r.raw);       // inventory changes about once a day
  return r;
}

export async function loadRwis() {
  const [inv, st] = await Promise.all([inventory("inv:rwis", PATHS.rwisInv), tryPaths(PATHS.rwisStat)]);
  return { debug: { inv: inv.path, stat: st.path, sample: JSON.stringify(st.raw).slice(0, 1500) }, list: normalizeRwis(inv.raw, st.raw) };
}
export async function loadDms() {
  const [inv, st] = await Promise.all([inventory("inv:dms", PATHS.dmsInv), tryPaths(PATHS.dmsStat)]);
  return { debug: { inv: inv.path, stat: st.path, sample: JSON.stringify(st.raw).slice(0, 1500) }, list: normalizeDms(inv.raw, st.raw) };
}

// Plain-language read of a station for popups and the Passes list.
export function describeRwis(s) {
  const bits = [];
  if (s.surface !== null) bits.push(`road ${s.surface}°F`);
  if (s.air !== null) bits.push(`air ${s.air}°F`);
  if (s.cond) bits.push(s.cond.toLowerCase());
  if (s.wind !== null) bits.push(`wind ${Math.round(s.wind)}`);
  return bits.join(" · ") || "No readings";
}
