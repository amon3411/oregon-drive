import * as MP from "./places.js";
import { QUICK, POLL, POLL2, CACHE_TTL, REGION, PASSES } from "./config.js";
import { store, state } from "./store.js";
import { esc, inRegion, haversine, fmtDist, fmtTime, miles } from "./util.js";
import { loadIncidents, loadCameras, KINDS } from "./tripcheck.js";
import { forecastAt } from "./weather.js";
import { record, hotspots } from "./history.js";
import { loadFires, fireGeoJson, fireRadius } from "./fire.js";
import { loadNws } from "./nws.js";
import { searchPlaces, categoryTag } from "./search.js";
import { loadEia, getPrices, setPrice, ageText, isStale } from "./gas.js";
import { alongRoute, fetchRoute, fetchRoutes, rankRoutes, instruction, incidentsNearRoute, distToRoute, hazardsAhead, snapToRoute } from "./routing.js";
import { watchLocation, keepAwake } from "./location.js";
import { createMap, map, setMapType, setData, point, incidentsGeoJson, camerasGeoJson, filterIncidents } from "./map.js";
import { poll, cacheGet, cacheSet } from "./net.js";
import { speedLimitAt } from "./speedlimit.js";
import { loadPois, poiGeoJson, POI_KINDS, CATEGORIES, searchNearby, searchAlong } from "./poi.js";
import { parseApiFile, saveApiDef, clearApiDef, getApiDef } from "./apidef.js";
import { loadRwis, loadDms, loadReports, describeRwis, describeReport, sentence, signLines, rwisFacts, reportFacts, factRows, clean } from "./roadwx.js";

const $ = id => document.getElementById(id);
const sheet = $("sheet"), turnEl = $("turn");
const BEND = [-121.3153, 44.0582];
const icon = (name, cls = "") => `<svg class="ic ${cls}"><use href="#i-${name}"/></svg>`;
let userMarker, spoken = {}, updatedAt = null, firstFix = false;
const KIND_ICON = { crash: "alert", closure: "block", police: "alert", weather: "wx", work: "cone", incident: "cone" };
const hidden = new Set(JSON.parse(store.get("hidden_kinds") || "[]"));
const applyFilter = () => filterIncidents(Object.keys(KINDS).filter(k => !hidden.has(k)));

/* ---------- small UI helpers ---------- */
function banner(msg) { $("bannerTxt").textContent = msg || ""; $("banner").style.display = msg ? "flex" : "none"; }
// Back button: every overlay (card, viewer, report, options, route) is a history entry, so Android Back closes the top one first.
const layers = []; let silent = 0, ghost = 0;
function openLayer(name, close, quiet) {
  const top = layers.find(l => l.name === name);
  if (top) { if (!quiet) top.close(); top.close = close; return; }   // same overlay, new content: same history entry
  layers.push({ name, close });
  if (ghost) { ghost--; history.replaceState({ layer: name }, ""); } else history.pushState({ layer: name }, "");
}
// Close an overlay from its own button. keep = something else opens right after, so reuse the history entry.
function closeLayer(name, keep) {
  const i = layers.findIndex(l => l.name === name); if (i < 0) return;
  const wasTop = i === layers.length - 1, l = layers.splice(i, 1)[0];
  l.close();
  if (wasTop) { if (keep) ghost++; else { silent++; history.back(); } }
}
function closeAllLayers() { while (layers.length) layers.pop().close(); }
function show(view, push = true) {
  closeAllLayers();
  // Each tab is a history entry, so the Android Back button returns to the map instead of closing the app.
  if (push && view !== "map" && !(history.state && history.state.v === view)) history.pushState({ v: view }, "");
  document.querySelectorAll(".view").forEach(n => n.classList.toggle("on", n.id === view));
  document.querySelectorAll("nav button").forEach(b => b.classList.toggle("on", b.dataset.v === view));
  if (view === "vAlerts") renderAlerts();
  if (view === "vYou") renderYou();
}
// Debug boxes: raw data is only turned into text when the Debug section is open (it can be large).
const dbg = {};
function setDebug(id, v, max = 3000) { dbg[id] = [v, max]; if ($("dbgBox").open) writeDebug(id); }
function writeDebug(id) { const [v, max] = dbg[id]; $(id).textContent = (typeof v === "string" ? v : JSON.stringify(v, null, 1)).slice(0, max); }
// Location messages clear themselves once a fix arrives.
let locMsg = false;
function locBanner(msg) { locMsg = true; banner(msg); }
let voiceOn = store.get("voice") !== "off";
function say(text) { if (!voiceOn) return; try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(text)); } catch (e) { /* ignore */ } }
// Arrow rotation for a maneuver (the base arrow points up).
function arrowDeg(m) {
  const mod = m.modifier || "";
  if (m.type === "arrive") return 0;
  return { "uturn": 180, "sharp right": 135, "right": 90, "slight right": 45, "straight": 0, "slight left": -45, "left": -90, "sharp left": -135 }[mod] || 0;
}
let follow = true;
function speedUi() {
  const el = $("speed"), chip = $("lySpeed");
  const on = () => store.get("speed_on") !== "off";
  const apply = () => { document.body.classList.toggle("nospeed", !on()); chip.classList.toggle("on", on()); };
  apply();
  chip.onclick = () => { store.set("speed_on", on() ? "off" : "on"); apply(); };
  const place = (l, t) => { const W = innerWidth - el.offsetWidth, H = innerHeight - el.offsetHeight;
    el.style.left = Math.max(0, Math.min(W, l)) + "px"; el.style.top = Math.max(0, Math.min(H, t)) + "px"; el.style.bottom = "auto"; };
  try { const p = JSON.parse(store.get("speed_pos")); if (p) place(p.x * innerWidth, p.y * innerHeight); } catch (e) { /* default spot */ }
  let drag = null, timer = null, dx = 0, dy = 0, moved = false;
  el.style.touchAction = "none";
  el.addEventListener("pointerdown", e => {
    el.setPointerCapture(e.pointerId); const r = el.getBoundingClientRect();
    drag = { x: e.clientX, y: e.clientY }; dx = e.clientX - r.left; dy = e.clientY - r.top; moved = false;
    clearTimeout(timer);
    timer = setTimeout(() => { if (!moved) { try { navigator.vibrate && navigator.vibrate(40); } catch (_) { /* ignore */ } store.set("speed_on", "off"); apply(); drag = null; } }, 800);
    el.classList.add("held");
  });
  el.addEventListener("pointermove", e => {
    if (!drag) return;
    if (!moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8) { moved = true; clearTimeout(timer); }
    if (moved) place(e.clientX - dx, e.clientY - dy);
  });
  const end = () => {
    clearTimeout(timer); el.classList.remove("held");
    if (drag && moved) { const r = el.getBoundingClientRect(); store.set("speed_pos", JSON.stringify({ x: r.left / innerWidth, y: r.top / innerHeight })); }
    drag = null;
  };
  el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
}
// Recent searches (shown when the search box is tapped, like Google Maps).
const recents = () => { try { return JSON.parse(store.get("recent")) || []; } catch (e) { return []; } };
function addRecent(lngLat, name) {
  const list = recents().filter(r => r.name !== name); list.unshift({ name, lngLat });
  store.set("recent", JSON.stringify(list.slice(0, 6)));
}
// "Search nearby" by category: chips under the search bar, a result list in the bottom sheet, red pins on the map.
let cat = null, catRows = [], only24 = false, cheapest = false, catCenter = null, catCtl, eia = null;
function catList() {
  let l = only24 ? catRows.filter(r => r.open24) : catRows;
  if (cheapest && cat && cat.id === "gas") { const pr = getPrices(); l = [...l].sort((a, b) => (pr[a.id] ? pr[a.id].p : 99) - (pr[b.id] ? pr[b.id].p : 99) || a.dist - b.dist); }
  return l;
}
function showFound() {
  const list = catList();
  setData("found", { type: "FeatureCollection", features: list.map((r, i) => ({ type: "Feature", properties: { i }, geometry: { type: "Point", coordinates: r.lngLat } })) });
}
function renderCat(loading, err) {
  const list = catList(), gas = cat.id === "gas", prices = getPrices();
  const priceLine = (r, i) => { const x = prices[r.id]; return `<div class="gp">${x ? `<b class="${isStale(x.t) ? "stale" : ""}">$${x.p.toFixed(2)}</b> <span>${ageText(x.t)}</span>` : `<span>No price yet</span>`} <button class="link" data-pr="${i}">${x ? "Update" : "Log price"}</button></div>`; };
  const rows = list.map((r, i) => `<div class="prow" data-i="${i}"><div class="pt"><div class="pn">${esc(r.name)}</div>
    <div class="ps">${miles(r.dist).toFixed(r.dist < 16000 ? 1 : 0)} mi${state.along ? " into your trip" : ""}${r.addr ? " · " + esc(r.addr) : ""}${r.open24 ? ` · <span class="ok">Open 24 hours</span>` : ""}</div>${gas ? priceLine(r, i) : ""}</div>
    <button class="btn primary sm" data-go="${i}">${state.along ? "Add stop" : `${icon("nav", "sm")}Go`}</button></div>`).join("");
  sheet.style.display = "block";
  sheet.innerHTML = `<div class="handle"></div><div class="phead"><div class="title">${esc(cat.title)}</div><button class="fab on" id="catClose" aria-label="Close">${icon("close")}</button></div>
    ${gas ? `<div class="gavg">${eia ? `<b>$${eia.price.toFixed(2)}</b> regular average · ${esc(eia.area)}, week of ${esc(eia.period)} <span class="dim">(EIA)</span>` : store.get("eia_key") ? "Loading the weekly average…" : "Add a free EIA key in Settings to see the weekly average."}</div>` : ""}
    <div class="pfilters"><button id="f24" class="${only24 ? "on" : ""}">Open 24 hours</button>${gas ? `<button id="fCheap" class="${cheapest ? "on" : ""}">Cheapest first</button>` : ""}<span class="dim small">${cheapest && gas ? "Logged prices" : "Sorted nearest first"}</span></div>
    <div class="plist">${loading ? `<div class="dim">Searching…</div>` : err ? `<div class="dim">${esc(err)}</div>` : rows || `<div class="dim">Nothing found near here. Try moving the map.</div>`}</div>`;
  $("catClose").onclick = closeCat;
  $("f24").onclick = () => { only24 = !only24; showFound(); renderCat(); };
  if ($("fCheap")) $("fCheap").onclick = () => { cheapest = !cheapest; showFound(); renderCat(); };
  sheet.querySelectorAll("[data-pr]").forEach(b => b.onclick = e => {
    e.stopPropagation(); const r = catList()[+b.dataset.pr], box = b.parentElement;
    box.innerHTML = `<input class="pin" type="number" inputmode="decimal" step="0.01" min="1" max="15" placeholder="3.89" aria-label="Price per gallon"> <button class="link" data-save>Save</button>`;
    const inp = box.querySelector("input"); inp.focus(); inp.onclick = ev => ev.stopPropagation();
    box.querySelector("[data-save]").onclick = ev => { ev.stopPropagation(); if (setPrice(r.id, inp.value)) { renderCat(); } else inp.classList.add("bad"); };
  });
  sheet.querySelectorAll(".prow").forEach(n => n.onclick = () => pickFound(+n.dataset.i));
  sheet.querySelectorAll("[data-go]").forEach(b => b.onclick = e => { e.stopPropagation(); pickFound(+b.dataset.go); });
}
function pickFound(i) {
  const r = catList()[i]; if (!r) return;
  if (state.along && state.dest) {                                  // a place along the route becomes a stop on the trip
    state.along = false; cat = null; setData("found"); state.stops = [...(state.stops || []), { lngLat: r.lngLat, name: r.name }].slice(0, 8); drawDest(); getRoute(); return;
  } const keep = cat; setData("found"); cat = null; $("areaBtn").style.display = "none"; setDest(r.lngLat, r.name + (r.addr ? ", " + r.addr : "")); state.lastCat = keep; }
function closeCat() { const back = state.along && state.routes; state.along = false; cat = null; catRows = []; setData("found"); sheet.style.display = "none"; $("areaBtn").style.display = "none"; document.querySelectorAll("#chips button").forEach(b => b.classList.remove("on")); if (back) renderRouteSheet(); }
async function runAlong(c) {
  if (!state.route) return;
  cat = c; state.along = true; only24 = false; cheapest = false; catCenter = null; $("areaBtn").style.display = "none";
  renderCat(true);
  if (catCtl) catCtl.abort(); catCtl = new AbortController();
  try { catRows = await searchAlong(c, state.route.geometry.coordinates, catCtl.signal); }
  catch (e) { if (e.name === "AbortError") return; catRows = []; renderCat(false, "Couldn't search along the route (" + (e.message || e) + ")."); return; }
  if (cat !== c) return;
  showFound(); renderCat();
}
async function runCat(c, here) {
  state.along = false;
  cat = c; only24 = false; cheapest = false; results.style.display = "none"; $("q").blur();
  const ctr = here || (map ? [map.getCenter().lng, map.getCenter().lat] : state.userPos || REGION.center);
  catCenter = ctr; $("areaBtn").style.display = "none";
  document.querySelectorAll("#chips button").forEach(b => b.classList.toggle("on", b.dataset.c === c.id));
  renderCat(true);
  if (catCtl) catCtl.abort(); catCtl = new AbortController();
  try { catRows = await searchNearby(c, ctr, catCtl.signal); }
  catch (e) { if (e.name === "AbortError") return; catRows = []; renderCat(false, "Couldn't search right now (" + (e.message || e) + ")."); return; }
  if (cat !== c) return;
  showFound(); renderCat();
  if (c.id === "gas" && !eia && store.get("eia_key")) loadEia(store.get("eia_key")).then(x => { if (x) { eia = x; if (cat === c) renderCat(); } }).catch(() => {});
  const pts = catList().slice(0, 8).map(r => r.lngLat).concat([ctr]);
  if (pts.length > 1 && map) { const b = pts.reduce((a, p) => [Math.min(a[0], p[0]), Math.min(a[1], p[1]), Math.max(a[2], p[0]), Math.max(a[3], p[1])], [180, 90, -180, -90]); map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: { top: 150, bottom: 330, left: 40, right: 40 }, maxZoom: 15, duration: 600 }); }
}
// Cameras and places (OpenStreetMap). Which kinds are shown is remembered; camera kinds also drive spoken warnings.
let pois = [];
const DEFAULT_KINDS = ["flock", "alpr", "speed", "red"];
let poiKinds = (() => { try { return JSON.parse(store.get("poi_kinds")) || DEFAULT_KINDS; } catch (e) { return DEFAULT_KINDS; } })();
if (!store.get("poi_flock_v1")) { store.set("poi_flock_v1", "1"); if (!poiKinds.includes("flock")) { poiKinds = ["flock", ...poiKinds]; store.set("poi_kinds", JSON.stringify(poiKinds)); } }
function showPois() { setData("poi", poiGeoJson(pois, poiKinds)); }
async function refreshPois() {
  try { pois = await loadPois(); showPois(); $("poiNote").textContent = pois.length ? "" : "No places found."; return true; }
  catch (e) { $("poiNote").textContent = "Couldn't load places (" + (e.message || e) + "). Will retry."; return false; }
}
function renderPoiPanel() {
  $("poiChips").innerHTML = Object.entries(POI_KINDS).map(([k, v]) => `<button data-k="${k}" class="lchip ${poiKinds.includes(k) ? "on" : ""}"><i style="background:${v.color}"></i>${v.label}</button>`).join("");
  $("poiChips").querySelectorAll("button").forEach(b => b.onclick = () => {
    const k = b.dataset.k; poiKinds = poiKinds.includes(k) ? poiKinds.filter(x => x !== k) : [...poiKinds, k];
    store.set("poi_kinds", JSON.stringify(poiKinds)); renderPoiPanel(); showPois();
  });
}

/* ---------- data refresh (each returns false on failure so polling backs off) ---------- */
async function refreshIncidents() {
  let res;
  try { res = await loadIncidents(); }
  catch (e) {
    const why = `${e.name || "Error"}: ${e.message || e}`;
    setDebug("debug", "Fetch failed: " + why);
    if (e.message === "NO_KEY") banner("Add your TripCheck API key in Settings to see incidents and cameras.");
    else banner("TripCheck request failed (" + why + "). See Settings, Debug.");
    return e.message === "NO_KEY";
  }
  try {
    const { raw, incidents } = res;
    setDebug("debug", raw, 4000);
    state.incidents = incidents;
    cacheSet("incidents", incidents);
    record(incidents);
    updatedAt = new Date();
    setData("inc", incidentsGeoJson(incidents));
    banner(incidents.length === 0 && ((raw && raw.incidents) || (Array.isArray(raw) ? raw : [])).length > 0 ? "TripCheck answered, but the incident format wasn't recognized. See Settings, Debug." : "");
    renderAlerts();
    return true;
  } catch (e) {
    banner("Got TripCheck data but couldn't show it (" + (e.message || e) + ")");
    return false;
  }
}

async function refreshNws() {
  try {
    const { list, geojson } = await loadNws();
    state.nws = list; state.nwsGeo = geojson; setData("nws", geojson); renderAlerts();
    return true;
  } catch (e) { return false; }
}

async function refreshFires() {
  try {
    const { list, perims } = await loadFires();
    state.fires = list.map(f => ({ ...f, radius: fireRadius(f) }));
    setData("fire", fireGeoJson(state.fires)); setData("fireperim", perims); renderAlerts();
    return true;
  } catch (e) { return false; }
}
const fmtAcres = a => a == null ? "Size not reported" : a >= 1000 ? `${(a / 1000).toFixed(a >= 10000 ? 0 : 1)}k acres` : `${a.toLocaleString()} acres`;
const fireLine = f => [fmtAcres(f.acres), f.contained == null ? "Containment not reported" : `${f.contained}% contained`].join(" · ");

async function refreshCameras(force = false) {
  if (!force) {
    const c = cacheGet("cameras", CACHE_TTL.cameras);
    if (c && c.length) { state.cameras = c; setData("cam", camerasGeoJson(c)); return true; }   // list changes daily: no network
  }
  try {
    const { raw, cameras } = await loadCameras();
    setDebug("debugCam", raw);
    state.cameras = cameras;
    if (cameras.length) cacheSet("cameras", cameras);
    setData("cam", camerasGeoJson(cameras));
    return true;
  } catch (e) { setDebug("debugCam", String(e.message || e)); return false; }
}

async function refreshRwis() {
  try {
    const { debug, list } = await loadRwis();
    setDebug("debugRw", debug);
    state.rwis = list; setData("rwis", incidentsGeoJson(list)); renderAlerts(); return true;
  } catch (e) { setDebug("debugRw", String(e.message || e)); return e.message === "NO_KEY" ? true : false; }
}
async function refreshDms() {
  try {
    const { debug, list } = await loadDms();
    setDebug("debugDms", debug);
    state.dms = list; setData("dms", incidentsGeoJson(list)); renderAlerts(); return true;
  } catch (e) { setDebug("debugDms", String(e.message || e)); return e.message === "NO_KEY" ? true : false; }
}

async function refreshReports() {
  try { const { list } = await loadReports(); state.reports = list; renderAlerts(); return true; }
  catch (e) { return e.message === "NO_KEY"; }
}

function nearest(list, pos, maxM) {
  let best = null, bd = maxM;
  list.forEach(x => { const d = haversine(pos, [x.lon, x.lat]); if (d < bd) { bd = d; best = x; } });
  return best;
}
// One card per mountain pass: nearest road station, sign, camera and incidents.
function passCards() {
  if (!PASSES.length) return "";
  return PASSES.map((p, i) => {
    const st = nearest(state.rwis, p.lngLat, 15000), sg = nearest(state.dms.filter(d => d.msg), p.lngLat, 15000), cam = nearest(state.cameras, p.lngLat, 8000);
    const inc = state.incidents.filter(x => haversine(p.lngLat, [x.lon, x.lat]) < 15000);
    const rep = nearest(state.reports, p.lngLat, 25000);
    const status = rep ? (rep.chains ? ["bad", "alert", "Chains or traction tires required"] : ["ok", "wx", "No chain rules posted"]) : null;
    const facts = [...(rep ? reportFacts(rep) : []), ...(st ? [["Station", describeRwis(st)]] : []), ...(inc.length ? [["Incidents", `${inc.length} nearby`]] : [])];
    const sign = sg ? signLines(sg) : [];
    return `<div class="pass"><div class="t">${esc(p.name)}</div>
      ${status ? `<span class="chip-warn ${status[0] === "bad" ? "chip-bad" : "chip-ok"}">${icon(status[1], "sm")}${esc(status[2])}</span>` : ""}
      ${facts.length ? `<div class="facts">${factRows(facts.map(([k, v]) => [esc(k), esc(v)]))}</div>` : `<div class="dim small" style="margin-top:8px">No station data nearby yet</div>`}
      ${sign.length ? `<div class="signbox">${icon("sign", "sm")}<div>${sign.map(l => `<div>${esc(l)}</div>`).join("")}</div></div>` : ""}
      <div class="go"><button data-p="${i}">Show on map</button>${cam ? `<button data-pc="${i}">Camera</button>` : ""}</div></div>`;
  }).join("");
}

function alertRow(ico, kind, title, sub, i) {
  return `<div class="item" ${i === undefined ? "" : `data-i="${i}"`}><span class="ico ${kind}">${icon(ico)}</span><div><div class="t">${esc(title)}</div><div class="s">${esc(sub)}</div></div></div>`;
}
function weatherCard(w) {
  const next = w.next.map(x => `<div class="hr"><div>${esc(x.t)}</div><b>${x.temp}°</b></div>`).join("");
  return `<div class="wxcard"><div class="wxmain"><span class="big">${w.temp}°${esc(w.unit)}</span><div><div>${esc(w.short)}</div><div class="dim small">${w.rain}% rain · wind ${esc(w.wind)}${w.place ? " · " + esc(w.place) : ""}</div></div></div>
    <div class="hours">${next}</div>${w.icy ? `<div class="chip-warn">${icon("wx")}Cold and wet: watch for ice</div>` : ""}</div>`;
}
let hereWx = null;
async function loadHereWeather() {
  try { hereWx = await forecastAt(state.userPos && inRegion(...state.userPos) ? state.userPos : BEND); renderAlerts(); } catch (e) { /* offline: card stays hidden */ }
}
function renderAlerts() {
  if (!$("vAlerts").classList.contains("on")) return;      // nothing to draw while the tab is hidden
  const el = $("alertList");
  const counts = {}; state.incidents.forEach(x => counts[x.kind] = (counts[x.kind] || 0) + 1);
  let h = `<div id="kinds">${Object.entries(KINDS).map(([k, n]) => `<button data-k="${k}" class="${hidden.has(k) ? "" : "on"}">${esc(n)}${counts[k] ? " " + counts[k] : ""}</button>`).join("")}</div>`;
  if (hereWx) h += `<div class="section">Weather ${state.userPos ? "here" : "in Bend"}</div>` + weatherCard(hereWx);
  h += `<div class="section">Weather alerts</div>`;
  h += state.nws.length ? state.nws.map(a => alertRow("wx", /severe|extreme/i.test(a.severity) ? "bad" : "warn", a.headline, (a.area || "").slice(0, 140))).join("") : `<div class="empty">No active weather alerts.</div>`;
  const flags = state.nws.filter(a => /red flag|fire weather/i.test(a.event || a.headline || ""));
  const fires = [...state.fires].sort((a, b) => (a.kind === "rx") - (b.kind === "rx") || (b.acres || 0) - (a.acres || 0)).slice(0, 10);
  h += `<div class="section">Wildfires</div>`;
  h += flags.map(a => alertRow("fire", "bad", a.headline, (a.area || "").slice(0, 140))).join("");
  h += fires.length ? fires.map(f => alertRow("fire", f.kind === "rx" ? "warn" : "bad", f.name + (f.kind === "rx" ? " (prescribed burn)" : ""), `${fireLine(f)}${f.county ? " · " + f.county + " County" : ""}`, undefined).replace('class="item"', `class="item" data-f="${state.fires.indexOf(f)}"`)).join("") : (flags.length ? "" : `<div class="empty">No active fires reported in Oregon.</div>`);
  h += `<div class="section">Mountain passes</div>` + passCards();
  const reps = state.reports.filter(r => r.chains || r.road || r.rules.length).sort((a, b) => b.chains - a.chains).slice(0, 12);
  if (reps.length) h += `<div class="section">Road conditions</div>` + reps.map(r => alertRow(r.chains ? "alert" : "wx", r.chains ? "bad" : "warn", r.name + (r.route ? ` (${r.route})` : ""), describeReport(r), undefined)).join("");
  h += `<div class="section">Road incidents</div>`;
  const shown = state.incidents.map((x, i) => [x, i]).filter(([x]) => !hidden.has(x.kind));
  h += shown.length ? shown.map(([x, i]) => alertRow(KIND_ICON[x.kind], /crash|closure/.test(x.kind) ? "bad" : "warn", x.title, x.detail, i)).join("") : `<div class="empty">No incidents in the selected types, or TripCheck isn't connected yet.</div>`;
  const hs = hotspots();
  if (hs.length) {
    h += `<div class="section">Recurring trouble spots</div><div class="dim small" style="margin-bottom:4px">Places with incidents on several different days, from this phone's history.</div>`;
    h += hs.map((x, i) => alertRow(KIND_ICON[x.kind], "warn", `${x.title}`, `Seen on ${x.days} days · mostly ${KINDS[x.kind].toLowerCase()}`, undefined).replace("class=\"item\"", `class="item" data-h="${i}"`)).join("");
  }
  el.innerHTML = h;
  el.querySelectorAll("[data-i]").forEach(n => n.onclick = () => {
    const x = state.incidents[+n.dataset.i]; show("map"); map.flyTo({ center: [x.lon, x.lat], zoom: 13 });
  });
  el.querySelectorAll("[data-f]").forEach(n => n.onclick = () => { const f = state.fires[+n.dataset.f]; show("map"); map.flyTo({ center: [f.lon, f.lat], zoom: 10 }); });
  el.querySelectorAll("[data-h]").forEach(n => n.onclick = () => { const x = hs[+n.dataset.h]; show("map"); map.flyTo({ center: [x.lon, x.lat], zoom: 13 }); });
  el.querySelectorAll("[data-p]").forEach(b => b.onclick = () => { show("map"); map.flyTo({ center: PASSES[+b.dataset.p].lngLat, zoom: 11 }); });
  el.querySelectorAll("[data-pc]").forEach(b => b.onclick = () => {
    const p = PASSES[+b.dataset.pc], cam = nearest(state.cameras, p.lngLat, 8000); show("map");
    map.flyTo({ center: [cam.lon, cam.lat], zoom: 12 }); setTimeout(() => cameraPopup(cam, [cam.lon, cam.lat]), 600);
  });
  el.querySelectorAll("#kinds button").forEach(b => b.onclick = () => {
    hidden.has(b.dataset.k) ? hidden.delete(b.dataset.k) : hidden.add(b.dataset.k);
    store.set("hidden_kinds", JSON.stringify([...hidden])); applyFilter(); renderAlerts();
  });
  $("alertSub").textContent = `${REGION.name}${updatedAt ? " · updated " + updatedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""}`;
}

/* ---------- destination and route ---------- */
let toastT;
function toast(t) {
  let el = $("toast"); if (!el) { el = document.createElement("div"); el.id = "toast"; document.body.appendChild(el); }
  el.textContent = t; el.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove("on"), 2600);
}
function renderMyPlaces() {
  const my = MP.load(store), el = $("myPlaces"); if (!el) return;
  const rows = [my.home && { ...my.home, k: "home", ic: "home", tag: "Home" }, my.work && { ...my.work, k: "work", ic: "work", tag: "Work" }, ...my.saved.map((s, i) => ({ ...s, k: "star", i, ic: "star", tag: "Saved" }))].filter(Boolean);
  el.innerHTML = rows.length ? rows.map((r, n) => `<div class="mp" data-n="${n}">${icon(r.ic, "sm")}<span><b>${esc(r.name.split(",")[0])}</b><small>${r.tag}</small></span><button data-x="${n}" aria-label="Remove">${icon("close", "sm")}</button></div>`).join("") : `<div class="dim small">Nothing saved yet. Open a place and tap Save, or set Home and Work from the search box.</div>`;
  el.querySelectorAll(".mp").forEach(n => n.onclick = () => { const r = rows[+n.dataset.n]; $("poiPanel").style.display = "none"; $("lyPoi").classList.remove("on"); setDest(r.lngLat, r.name); });
  el.querySelectorAll("[data-x]").forEach(n => n.onclick = ev => { ev.stopPropagation(); const r = rows[+n.dataset.x]; if (r.k === "star") MP.toggleSaved(store, r.name, r.lngLat); else MP.clearSlot(store, r.k); drawSaved(); });
}
// "You" tab: Home and Work, starred places, and recent places, in lists like Google Maps.
function renderYou() {
  const my = MP.load(store), rec = recents();
  const row = (ic, name, sub, attrs, x) => `<div class="yr" ${attrs} tabindex="0" role="button">${icon(ic)}<span><b>${esc(name)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</span>${x || ""}</div>`;
  const slot = (k, label, ic) => my[k] ? row(ic, label, my[k].name.split(",").slice(0, 2).join(","), `data-go="${k}"`, `<button class="rm" data-clr="${k}" aria-label="Remove ${label}">${icon("close", "sm")}</button>`) : row(ic, label, "Set address", `data-set="${k}"`);
  $("youSlots").innerHTML = slot("home", "Home", "home") + slot("work", "Work", "work");
  $("youSaves").innerHTML = my.saved.length ? my.saved.map((s, i) => row("star", s.name.split(",")[0], s.name.split(",").slice(1, 3).join(","), `data-sv="${i}"`, `<button class="rm" data-unsave="${i}" aria-label="Remove ${esc(s.name.split(",")[0])}">${icon("close", "sm")}</button>`)).join("") : `<div class="dim small yempty">No saved places yet. Open a place and tap Save.</div>`;
  $("youRecent").innerHTML = rec.length ? rec.map((r, i) => row("clock", r.name.split(",")[0], r.name.split(",").slice(1, 3).join(","), `data-rc="${i}"`)).join("") : `<div class="dim small yempty">Places you search for show up here.</div>`;
  const go = p => { show("map"); setDest(p.lngLat, p.name); };
  $("vYou").querySelectorAll("[data-go]").forEach(n => n.onclick = () => go(my[n.dataset.go]));
  $("vYou").querySelectorAll("[data-sv]").forEach(n => n.onclick = () => go(my.saved[+n.dataset.sv]));
  $("vYou").querySelectorAll("[data-rc]").forEach(n => n.onclick = () => go(rec[+n.dataset.rc]));
  $("vYou").querySelectorAll("[data-set]").forEach(n => n.onclick = () => { show("map"); state.pickFor = n.dataset.set; q.value = ""; q.placeholder = `Search for your ${n.dataset.set} address`; q.focus(); });
  $("vYou").querySelectorAll("[data-clr]").forEach(n => n.onclick = ev => { ev.stopPropagation(); MP.clearSlot(store, n.dataset.clr); drawSaved(); renderYou(); });
  $("vYou").querySelectorAll("[data-unsave]").forEach(n => n.onclick = ev => { ev.stopPropagation(); const s = my.saved[+n.dataset.unsave]; MP.toggleSaved(store, s.name, s.lngLat); drawSaved(); renderYou(); });
  $("vYou").querySelectorAll(".yr").forEach(n => n.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); n.click(); } });
  $("youClear").onclick = () => { store.set("recent", "[]"); renderYou(); };
}
function drawSaved() {
  renderMyPlaces(); setData("saved", MP.mapPoints(MP.load(store))); }
const avoidOpts = () => { try { return JSON.parse(store.get("avoid")) || {}; } catch (e) { return {}; } };
function drawDest() {
  const pts = [...(state.stops || []), state.dest].filter(Boolean).map(x => x.lngLat);
  setData("dest", pts.length ? { type: "FeatureCollection", features: pts.map(c => point(c)) } : null);
}
function setDest(lngLat, name) {
  if (state.pickFor === "stop" && state.dest) {          // adding a stop to the trip
    state.pickFor = null; q.placeholder = "Search here"; q.value = "";
    state.stops = [...(state.stops || []), { lngLat, name }].slice(0, 8); drawDest(); getRoute(); return;
  }
  if (state.pickFor) {                                  // choosing a Home / Work address from search
    const slot = state.pickFor; state.pickFor = null; q.placeholder = "Search here";
    MP.setSlot(store, slot, name, lngLat); drawSaved(); map.flyTo({ center: lngLat, zoom: 13 });
    toast(`${slot === "home" ? "Home" : "Work"} set to ${name.split(",")[0]}`); return;
  }
  state.dest = { lngLat, name }; state.stops = []; addRecent(lngLat, name);
  drawDest();
  const [first, ...rest] = name.split(",");
  sheet.style.display = "block";
  sheet.innerHTML = `<div class="handle"></div><div class="title">${esc(first)}</div>${rest.length ? `<div class="sub">${esc(rest.slice(0, 3).join(","))}</div>` : ""}
    <div class="actions"><button class="btn primary" id="goRoute">${icon("nav")}Directions</button><button class="btn" id="clear">Clear</button></div>
    <div class="qa"><button id="qaSave" class="lchip ${MP.isSaved(store, lngLat) ? "on" : ""}">${icon("star", "sm")}${MP.isSaved(store, lngLat) ? "Saved" : "Save"}</button><button id="qaHome" class="lchip">${icon("home", "sm")}Set as home</button><button id="qaWork" class="lchip">${icon("work", "sm")}Set as work</button><button id="qaShare" class="lchip">${icon("share", "sm")}Share</button></div>`;
  $("qaSave").onclick = () => { const on = MP.toggleSaved(store, name, lngLat); drawSaved(); $("qaSave").classList.toggle("on", on); $("qaSave").lastChild.textContent = on ? "Saved" : "Save"; };
  $("qaHome").onclick = () => { MP.setSlot(store, "home", name, lngLat); drawSaved(); toast("Home set"); };
  $("qaWork").onclick = () => { MP.setSlot(store, "work", name, lngLat); drawSaved(); toast("Work set"); };
  $("qaShare").onclick = async () => {
    const url = MP.shareUrl(name, lngLat), text = `${name.split(",")[0]} ${url}`;
    try { if (navigator.share) await navigator.share({ title: name.split(",")[0], text, url }); else { await navigator.clipboard.writeText(url); toast("Link copied"); } }
    catch (e) { if (e.name !== "AbortError") toast(url); }
  };
  $("goRoute").onclick = getRoute;
  $("clear").onclick = () => { if (layers.some(l => l.name === "route")) closeLayer("route"); else clearAll(); };
  forecastAt(lngLat).then(w => {
    if (!state.dest || state.dest.lngLat !== lngLat) return;
    const s = sheet.querySelector(".sub") || sheet.querySelector(".title");
    s.insertAdjacentHTML("afterend", `<div class="sub wxline">${icon("wx", "sm")} ${w.temp}°${esc(w.unit)}, ${esc(w.short)}${w.icy ? " · watch for ice" : ""}</div>`);
  }).catch(() => {});
  map.flyTo({ center: lngLat, zoom: Math.max(map.getZoom(), 11) });
}

function clearAll() {
  const ri = layers.findIndex(l => l.name === "route"); if (ri >= 0) layers.splice(ri, 1);   // reset from code: drop the entry, no history move
  stopNav(); state.dest = null; state.route = null; sheet.style.display = "none"; $("q").value = "";
  state.pickFor = null; q.placeholder = "Search here"; state.stops = []; routeLabels.forEach(mk => mk.remove()); routeLabels = []; setData("dest"); setData("route"); setData("routealt"); state.routes = null;
}

async function getOrigin() {
  startLocation();
  for (let i = 0; i < 25 && !state.userPos; i++) await new Promise(r => setTimeout(r, 100));   // wait up to 2.5 s for a first fix
  return state.userPos && inRegion(...state.userPos) ? state.userPos : BEND;   // outside the service area: start from Bend so it's testable anywhere
}

const viaOf = r => (r.legs[0].steps.filter(x => x.name).sort((p, q) => q.distance - p.distance)[0] || {}).name || "";
const routeCtx = () => ({ fires: state.fires, incidents: state.incidents, rwis: state.rwis, reports: state.reports, dms: state.dms });

async function getRoute() {
  sheet.innerHTML = `<div class="handle"></div><div class="sub">Finding routes…</div>`;
  const from = await getOrigin();
  try {
    state.from = from;
    const got = await fetchRoutes(from, state.dest.lngLat, (state.stops || []).map(x => x.lngLat), avoidOpts());
    state.routes = rankRoutes(got, routeCtx()); state.routes.ignoredAvoid = got.ignoredAvoid;
    selectRoute(0, true);
  } catch (e) {
    sheet.innerHTML = `<div class="handle"></div><div class="sub">${esc(e.message)}</div><div class="actions"><button class="btn" id="clear">Clear</button></div>`;
    $("clear").onclick = () => { if (layers.some(l => l.name === "route")) closeLayer("route"); else clearAll(); };
  }
}

// Show one of the ranked routes as the main line; the others stay grey and tappable.
function selectRoute(i, fit) {
  const list = state.routes, cur = list[i]; if (!cur) return;
  state.routeIdx = i; state.route = cur.route;
  setData("route", { type: "Feature", properties: {}, geometry: cur.route.geometry });
  setData("routealt", { type: "FeatureCollection", features: list.map((x, k) => ({ type: "Feature", properties: { i: k }, geometry: x.route.geometry })).filter((_, k) => k !== i) });
  if (fit) {
    const coords = cur.route.geometry.coordinates;
    map.fitBounds(coords.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0])), { padding: { top: 140, bottom: 420, left: 40, right: 40 } });
  }
  openLayer("route", clearAll, true); renderRouteSheet(); drawRouteLabels();
}

function routeLabel(x, i) { return i === 0 ? (x.fastest ? "Best" : "Recommended") : x.fastest ? "Fastest" : "Alternative"; }

function renderRouteSheet() {
  const list = state.routes, i = state.routeIdx, x = list[i], r = x.route;
  const signs = incidentsNearRoute(r, state.dms.filter(d => d.msg), 400);
  const chip = (cls, ic, t) => `<span class="chip-warn ${cls}">${icon(ic, "sm")}${t}</span>`;
  let chips = "";
  if (x.closure) chips += chip("chip-bad", "block", "Closure on this route");
  if (x.crash) chips += chip("chip-bad", "alert", `${x.crash} crash${x.crash > 1 ? "es" : ""}`);
  if (x.chains) chips += chip("chip-bad", "alert", "Chain or traction rules");
  if (x.icy) chips += chip("", "temp", `Freezing at ${x.icy} station${x.icy > 1 ? "s" : ""}`);
  if (x.work) chips += chip("", "cone", `${x.work} road work`);
  if (x.wx) chips += chip("", "wx", `${x.wx} weather alert${x.wx > 1 ? "s" : ""}`);
  if (signs.length) chips += chip("", "sign", esc(signs[0].msg.slice(0, 60)));
  if (!chips) chips = chip("chip-ok", "nav", "Clear on current data");
  // Why the app recommends this one, compared with the quickest route.
  const quick = list.find(y => y.fastest), extra = quick ? Math.max(0, Math.round((r.duration - quick.route.duration) / 60)) : 0;
  const note = (i === 0 && quick && quick !== x)
    ? (quick.closure ? `Recommended: the quickest route has a closure on it. This one adds ${extra} min of driving.`
      : `Recommended: about ${Math.round(quick.penaltyMin - x.penaltyMin)} min less expected delay and risk than the quickest route, for ${extra} min more driving.`) : "";
  const arrive = new Date(Date.now() + r.duration * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const stepsHtml = r.legs[0].steps.map((st, k, all) => `<div class="st">${icon("arrow", "sm turn")}<span>${esc(instruction(st))}</span></div>${k < all.length - 1 ? `<div class="dv"><small>${fmtDist(st.distance)}</small><i></i></div>` : ""}`).join("");
  sheet.innerHTML = `<div class="handle"></div>
    <div class="rhead"><div class="title">Drive</div><div class="rbtns">
      <button id="optBtn" class="rb" aria-label="Trip options">${icon("sliders")}</button>
      <button id="shareRoute" class="rb" aria-label="Share trip">${icon("share")}</button>
      <button id="clear" class="rb" aria-label="Close directions">${icon("close")}</button></div></div>
    ${list.length > 1 ? `<div class="routes" role="tablist">${list.map((y, k) => `<button role="tab" aria-selected="${k === i}" data-r="${k}" class="${k === i ? "on" : ""}"><b>${fmtTime(y.route.duration)}</b><span>${routeLabel(y, k)}${viaOf(y.route) ? " · " + esc(viaOf(y.route)) : ""}</span><span class="dg dg-${y.danger.level}">${y.danger.label}</span></button>`).join("")}</div>` : ""}
    <div class="drate dg-${x.danger.level}" role="group" aria-label="Danger rating: ${x.danger.label}, ${x.danger.score} out of 100">
      <div class="dtop"><b>${x.danger.label}</b><div class="dbar" aria-hidden="true"><i style="width:${Math.max(4, x.danger.score)}%"></i></div><span>${x.danger.score}/100</span></div>
      <small>${x.danger.reasons.length ? esc(x.danger.reasons.slice(0, 3).join(" · ")) : "Nothing reported on this route right now"}</small></div>
    <div class="eta"><b>${fmtTime(r.duration)}</b><span>(${miles(r.distance).toFixed(0)} mi)</span></div>
    <div class="sub">Arrive at ${arrive}${viaOf(r) ? " · via " + esc(viaOf(r)) : ""}${state.from === BEND ? " · starting from Bend" : ""}</div>
    <div class="rowline">${chips}</div>${note ? `<div class="note">${esc(note)}</div>` : ""}${state.routes && state.routes.ignoredAvoid ? `<div class="note">The route server couldn't avoid that, so this is the normal route.</div>` : ""}
    ${(state.stops || []).map((s, k) => `<div class="stoprow">${icon("pin", "sm")}<span>Stop ${k + 1}: ${esc(s.name.split(",")[0])}</span><button data-rmstop="${k}" aria-label="Remove stop ${k + 1}">${icon("close", "sm")}</button></div>`).join("")}
    <div class="qa along" role="group" aria-label="Search along the route"><span class="dim small">Along the route</span>${["gas", "coffee", "food", "ev", "rest"].map(id => { const c = CATEGORIES.find(x => x.id === id); return `<button class="lchip" data-along="${id}">${esc(c.label)}</button>`; }).join("")}</div>
    ${state.showSteps ? `<div class="steps">${stepsHtml}</div>` : ""}
    <div class="actions pills"><button class="btn primary" id="tripBtn">${icon("alert")}Trip report</button><button class="btn" id="addStop">${icon("pin")}Stops</button><button class="btn" id="stepsBtn" aria-expanded="${!!state.showSteps}">${state.showSteps ? "Hide steps" : "Steps"}</button></div>`;
  sheet.querySelectorAll(".st .turn").forEach((el, k) => { el.style.transform = `rotate(${arrowDeg(r.legs[0].steps[k].maneuver)}deg)`; });
  sheet.querySelectorAll("[data-along]").forEach(b => b.onclick = () => runAlong(CATEGORIES.find(c => c.id === b.dataset.along)));
  $("stepsBtn").onclick = () => { state.showSteps = !state.showSteps; renderRouteSheet(); };
  $("optBtn").onclick = openTripOpts;
  $("shareRoute").onclick = shareTrip;
  $("addStop").onclick = () => { state.pickFor = "stop"; q.value = ""; q.placeholder = "Search for a stop"; q.focus(); };
  sheet.querySelectorAll("[data-rmstop]").forEach(b => b.onclick = () => { state.stops.splice(+b.dataset.rmstop, 1); drawDest(); getRoute(); });
  sheet.querySelectorAll("[data-r]").forEach(b => b.onclick = () => selectRoute(+b.dataset.r, false));
  $("tripBtn").onclick = openTripReport;
  $("clear").onclick = () => { if (layers.some(l => l.name === "route")) closeLayer("route"); else clearAll(); };
}

// Trip options: full-screen list of switches, like Google Maps.
// ---- Trip report: everything on or near the route, in order from the start ----
const tripItems = x => {
  const r = x.route, inc = state.incidents, miLabel = m => `Mile ${miles(m).toFixed(0)}`;
  const mk = (a, o) => ({ at: a.at, off: a.off, ...o });
  const fires = [], warns = [], police = [], cams = [], plates = [], svc = [];
  for (const a of alongRoute(r, inc, 500)) {
    const i = a.item, o = mk(a, { id: i.id, kind: i.kind, title: sentence(i.title), detail: clean(i.detail), lon: i.lon, lat: i.lat });
    (i.kind === "police" ? police : warns).push(o);
  }
  for (const a of alongRoute(r, state.reports.filter(z => z.chains), 4000)) warns.push(mk(a, { kind: "weather", title: "Chains or traction tires required", detail: clean(a.item.name || ""), lon: a.item.lon, lat: a.item.lat }));
  for (const a of alongRoute(r, state.rwis.filter(z => z.icy), 3000)) warns.push(mk(a, { kind: "weather", title: "Freezing at " + sentence(a.item.name), detail: "Watch for ice on the road", lon: a.item.lon, lat: a.item.lat }));
  for (const a of alongRoute(r, state.dms.filter(d => d.msg), 400)) warns.push(mk(a, { kind: "sign", title: "Message sign", detail: signLines(a.item).join(" / "), lon: a.item.lon, lat: a.item.lat }));
  for (const a of alongRoute(r, state.cameras, 500)) cams.push(mk(a, { title: a.item.name, detail: [a.item.route, a.item.milepoint && "Milepost " + a.item.milepoint].filter(Boolean).join(" · "), url: a.item.url, lon: a.item.lon, lat: a.item.lat, cam: a.item }));
  for (const a of alongRoute(r, pois.filter(z => ["flock", "alpr", "speed", "red"].includes(z.kind)), 300)) {
    const z = a.item;
    plates.push(mk(a, { kind: z.kind, title: z.name || POI_KINDS[z.kind].label, detail: [POI_KINDS[z.kind].label, z.owner && "Run by " + z.owner, z.maxspeed && "Limit " + z.maxspeed, z.dir && "Faces " + z.dir].filter(Boolean).join(" · "), lon: z.lon, lat: z.lat }));
  }
  for (const a of alongRoute(r, pois.filter(z => ["fuel", "ev", "rest"].includes(z.kind)), 1500)) svc.push(mk(a, { kind: a.item.kind, title: a.item.name || POI_KINDS[a.item.kind].label, detail: POI_KINDS[a.item.kind].label, lon: a.item.lon, lat: a.item.lat }));
  for (const a of alongRoute(r, state.fires, 12000)) { const f = a.item; if (a.off <= 3000 + (f.radius || 0) + (f.kind === "rx" ? 0 : 6000)) fires.push(mk(a, { kind: "fire", title: f.name + (f.kind === "rx" ? " (prescribed burn)" : ""), detail: `${fireLine(f)} · ${miles(a.off).toFixed(0)} mi from the route`, lon: f.lon, lat: f.lat })); }
  const by = (l) => l.sort((a, b) => a.at - b.at);
  return { fires: by(fires), warns: by(warns), police: by(police), cams, plates, svc, miLabel };
};
const ICON_OF = { fire: "fire", crash: "alert", closure: "block", police: "alert", weather: "temp", work: "cone", incident: "alert", sign: "sign", flock: "cam", alpr: "cam", speed: "cam", red: "cam", fuel: "pin", ev: "pin", rest: "pin" };
function tripRows(list, mi, more) {
  if (!list.length) return "";
  return list.map((o, n) => `<div class="tr" data-lon="${o.lon}" data-lat="${o.lat}"><span class="tri">${icon(ICON_OF[o.kind] || "cam", "sm")}</span>
    <span class="trt"><b>${esc(o.title)}</b>${o.detail ? `<small>${esc(o.detail)}</small>` : ""}</span><span class="trm">${esc(mi(o.at))}</span>
    <span class="tra">${o.cam ? `<button class="lchip" data-feed="${n}">View live</button>` : ""}<button class="lchip" data-show="1">Show on map</button></span></div>`).join("");
}
function openTripReport() {
  const x = state.routes[state.routeIdx], T = tripItems(x), box = $("tripRep"), d = x.danger;
  const mi = m => `Mile ${miles(m).toFixed(0)}`;
  const sec = (title, n, body, empty) => `<h3>${esc(title)} <span>${n}</span></h3>${n ? body : `<p class="dim small">${esc(empty)}</p>`}`;
  $("trBody").innerHTML = `
    <div class="drate dg-${d.level}"><div class="dtop"><b>${d.label}</b><span>${d.score}/100</span></div><div class="dbar" aria-hidden="true"><i style="width:${Math.max(4, d.score)}%"></i></div>
      <small>${esc(fmtTime(x.route.duration))} · ${miles(x.route.distance).toFixed(0)} mi${viaOf(x.route) ? " · via " + esc(viaOf(x.route)) : ""}. Based on live TripCheck data, not a forecast.</small></div>
    ${sec("Safety warnings", T.warns.length, `<div class="trl" data-sec="warns">${tripRows(T.warns, mi)}</div>`, "Nothing reported on this route right now.")}
    ${sec("Wildfires near the route", T.fires.length, `<div class="trl" data-sec="fires">${tripRows(T.fires, mi)}</div>`, "No active fires reported near this route.")}
    ${sec("Police alerts", T.police.length, `<div class="trl" data-sec="police">${tripRows(T.police, mi)}</div>`, "No police activity listed by ODOT along this route. Police only appear when ODOT reports them.")}
    ${sec("Traffic cameras", T.cams.length, `<div class="trl" data-sec="cams">${tripRows(T.cams, mi)}</div>`, "No traffic cameras on this route.")}
    ${sec("Flock, plate reader and speed cameras", T.plates.length, `<div class="trl" data-sec="plates">${tripRows(T.plates, mi)}</div>`, "None mapped on this route. OpenStreetMap volunteers map these, so some may be missing.")}
    ${sec("Gas, charging and rest stops", T.svc.length, `<div class="trl" data-sec="svc">${tripRows(T.svc.slice(0, 15), mi)}</div>`, "None found within a mile of the route.")}`;
  box.querySelectorAll(".trl").forEach(l => {
    const list = T[l.dataset.sec];
    l.querySelectorAll("[data-show]").forEach(b => b.onclick = () => { const r = b.closest(".tr"); closeLayer("tripRep"); map.flyTo({ center: [+r.dataset.lon, +r.dataset.lat], zoom: 14 }); });
    l.querySelectorAll("[data-feed]").forEach(b => b.onclick = () => { const o = list[+b.dataset.feed]; closeLayer("tripRep", true); cameraPopup(o.cam, [o.lon, o.lat]); });
  });
  openLayer("tripRep", () => { box.hidden = true; }); box.hidden = false; box.scrollTop = 0; $("trClose").focus();
}
$("trClose").onclick = () => closeLayer("tripRep");

function openTripOpts() {
  const a = avoidOpts(), box = $("tripOpts");
  box.querySelectorAll(".sw").forEach(b => { b.setAttribute("aria-checked", String(!!a[b.dataset.k])); b.onclick = () => { const o = avoidOpts(); o[b.dataset.k] = !o[b.dataset.k]; store.set("avoid", JSON.stringify(o)); b.setAttribute("aria-checked", String(!!o[b.dataset.k])); box.dataset.changed = "1"; }; });
  openLayer("tripOpts", () => { box.hidden = true; if (box.dataset.changed) { box.dataset.changed = ""; if (state.dest) getRoute(); } });
  box.hidden = false; $("toClose").focus();
  $("toClose").onclick = () => closeLayer("tripOpts");
}
async function shareTrip() {
  const d = state.dest; if (!d) return;
  const url = MP.shareUrl(d.name, d.lngLat), title = "Trip to " + d.name.split(",")[0];
  try { if (navigator.share) await navigator.share({ title, text: `${title} ${url}`, url }); else { await navigator.clipboard.writeText(url); toast("Link copied"); } }
  catch (e) { if (e.name !== "AbortError") toast(url); }
}

// Route times on the map, like Google's bubbles: the chosen route is filled, the others are outlined.
let routeLabels = [];
function drawRouteLabels() {
  routeLabels.forEach(mk => mk.remove()); routeLabels = [];
  if (!state.routes || state.navOn) return;
  state.routes.forEach((x, k) => {
    const c = x.route.geometry.coordinates, at = c[Math.floor(c.length * (0.35 + 0.15 * k))] || c[Math.floor(c.length / 2)];
    const el = document.createElement("button"); el.className = "rlabel dg-" + x.danger.level + (k === state.routeIdx ? " sel" : ""); el.textContent = fmtTime(x.route.duration);
    el.setAttribute("aria-label", `Route ${k + 1}, ${fmtTime(x.route.duration)}`); el.onclick = ev => { ev.stopPropagation(); selectRoute(k, false); };
    routeLabels.push(new maplibregl.Marker({ element: el }).setLngLat(at).addTo(map));
  });
}

/* ---------- turn-by-turn ---------- */
function startNav() {
  if (!state.route) return;
  state.navOn = true; state.stepIdx = 1; spoken = {}; offCount = 0; follow = true; hazSpoken = {}; snapIdx = 0; trimIdx = -1; carPos = null;
  document.body.classList.add("driving"); routeLabels.forEach(mk => mk.remove()); routeLabels = [];
  setData("routealt");                                   // drive mode shows just the chosen line
  sheet.style.display = "none"; turnEl.style.display = "flex"; $("speed").style.display = "flex";
  const first = state.route.legs[0].steps[0];
  $("turnDist").textContent = ""; $("turnTxt").textContent = first ? instruction(first) : "Start";
  say($("turnTxt").textContent);
  updateDriveBar(state.route.distance);
  keepAwake(true);
  startLocation();
}
function stopNav() {
  state.navOn = false; cancelAnimationFrame(carAnim); if (carMarker) carMarker.remove(); carPos = null; turnEl.style.display = "none"; $("hazard").style.display = "none"; $("recenter").style.display = "none"; keepAwake(false);
  document.body.classList.remove("driving");
  if (!state.speed || state.speed < 0.5) $("speed").style.display = "none";
  if (map) map.easeTo({ pitch: 0, bearing: 0, padding: { top: 0, bottom: 0, left: 0, right: 0 }, duration: 500 });
  try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
}
function updateDriveBar(remM) {
  const r = state.route, secs = r.duration * (remM / Math.max(r.distance, 1));
  $("dbTime").textContent = fmtTime(secs);
  $("dbSub").textContent = `${miles(remM).toFixed(remM < 16000 ? 1 : 0)} mi · arrive ${new Date(Date.now() + secs * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  $("dbVia").textContent = viaOf(r) ? "via " + viaOf(r) : "";
}
let offCount = 0, lastReroute = 0;
async function reroute() {
  lastReroute = Date.now(); offCount = 0;
  try {
    say("Rerouting");
    state.route = await fetchRoute(state.userPos, state.dest.lngLat);
    state.stepIdx = 1; spoken = {}; snapIdx = 0; trimIdx = -1;
    setData("route", { type: "Feature", properties: {}, geometry: state.route.geometry });
  } catch (e) { /* keep the old route and try again later */ }
}
let hazSpoken = {};
const HAZ = { crash: "Crash", closure: "Road closed", police: "Police activity", weather: "Hazardous conditions", work: "Road work", incident: "Incident" };
function hazardCheck() {
  const all = state.incidents.filter(x => x.kind !== "work" && x.kind !== "incident");
  const ahead = hazardsAhead(state.route, state.userPos, all, 12000, 300).filter(h => h.dist > 100);
  // Mapped cameras and rail crossings the driver has switched on: warn within about half a mile.
  const warn = pois.filter(x => poiKinds.includes(x.kind) && POI_KINDS[x.kind].alert);
  for (const h of hazardsAhead(state.route, state.userPos, warn, 800, 40)) if (h.dist > 30) ahead.push({ inc: { id: h.inc.id, kind: h.inc.kind, label: POI_KINDS[h.inc.kind].alert.replace(" ahead", "") }, dist: h.dist });
  ahead.sort((a, b) => a.dist - b.dist);
  const el = $("hazard");
  if (!ahead.length) { el.style.display = "none"; return; }
  const h = ahead[0], label = h.inc.label || HAZ[h.inc.kind] || "Incident";
  $("hazardTxt").textContent = `${label} ahead in ${fmtDist(h.dist)}`;
  el.style.display = "flex";
  if (!hazSpoken[h.inc.id] && h.dist < 8000) { hazSpoken[h.inc.id] = 1; say(`${label} ahead in ${fmtDist(h.dist)}`); }
}
// The car: a Google-style blue arrow that glides between fixes and points along the road.
let carMarker, carAnim, carPos = null, carBrg = 0, snapIdx = 0, trimIdx = -1;
function ensureCar() {
  if (carMarker) return;
  const el = document.createElement("div"); el.className = "car";
  el.innerHTML = '<svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="21" fill="#fff" stroke="#0b57d0" stroke-width="2.5"/><path d="M24 9 36 36 24 30 12 36Z" fill="#0b57d0"/></svg>';
  carMarker = new maplibregl.Marker({ element: el, rotationAlignment: "map", pitchAlignment: "viewport" });
}
function moveCar(to, brg) {
  ensureCar(); if (!carMarker._map) carMarker.setLngLat(to).addTo(map);
  cancelAnimationFrame(carAnim);
  const from = carPos || to, b0 = carBrg, db = ((brg - b0 + 540) % 360) - 180, t0 = performance.now();
  const tick = now => {
    const k = Math.min(1, (now - t0) / 900);
    carPos = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k]; carBrg = (b0 + db * k + 360) % 360;
    carMarker.setLngLat(carPos).setRotation(carBrg);
    if (k < 1) carAnim = requestAnimationFrame(tick);
  };
  carAnim = requestAnimationFrame(tick);
}
function stepEnds(rt) {
  if (rt._ends) return rt._ends;
  let s = 0; rt._ends = rt.legs[0].steps.map(x => (s += x.distance)); return rt._ends;
}
function navUpdate() {
  if (!state.navOn || !state.userPos) return;
  const rt = state.route, sn = snapToRoute(rt, state.userPos, snapIdx);
  if (!sn) return;
  // More than ~100 m off the line for 3 fixes in a row: ask for a new route (at most every 15 s).
  const on = sn.dist <= 100;
  if (!on) { if (++offCount >= 3 && Date.now() - lastReroute > 15000) { reroute(); return; } } else { offCount = 0; snapIdx = sn.idx; }
  const pos = on ? sn.point : state.userPos;
  const gps = (state.speed || 0) > 2.5 && typeof state.heading === "number" && isFinite(state.heading);
  const brg = on ? sn.bearing : gps ? state.heading : carBrg;
  moveCar(pos, brg);
  // Draw only the road still ahead.
  if (on && sn.idx !== trimIdx) {
    trimIdx = sn.idx;
    setData("route", { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [sn.point, ...rt.geometry.coordinates.slice(sn.idx + 1)] } });
  }
  // Maneuver distance measured along the road, not as the crow flies.
  const steps = rt.legs[0].steps, ends = stepEnds(rt);
  while (state.stepIdx < steps.length - 1 && ends[state.stepIdx - 1] - sn.along < 15) state.stepIdx++;
  const s = steps[state.stepIdx]; if (!s) return;
  const d = Math.max(0, ends[state.stepIdx - 1] - sn.along);
  $("turnDist").textContent = fmtDist(d); $("turnTxt").textContent = instruction(s);
  $("turnIc").style.transform = `rotate(${arrowDeg(s.maneuver)}deg)`;
  const nx = steps[state.stepIdx + 1];
  $("turnThen").textContent = nx && nx.maneuver.type !== "arrive" && s.distance < 600 ? "Then " + instruction(nx).toLowerCase() : "";
  updateDriveBar(Math.max(0, rt.distance - sn.along));
  const stage = d < 60 ? 3 : d < 150 ? 2 : d < 800 ? 1 : 0, key = state.stepIdx + ":" + stage;
  if (stage && !spoken[key] && !(stage === 1 && s.distance < 300)) { spoken[key] = 1; say(stage === 3 ? instruction(s) : `In ${fmtDist(d)}, ${instruction(s)}`); }
  if (s.maneuver.type === "waypoint" && d < 40 && !spoken["w" + state.stepIdx]) { spoken["w" + state.stepIdx] = 1; say("You have reached your stop"); }
  if (s.maneuver.type === "arrive" && d < 40) { say("You have arrived"); stopNav(); return; }
  hazardCheck();
  // Camera: behind the car, looking down the road, car in the lower third.
  if (!follow) return;
  const v = state.speed || 0;
  map.easeTo({ center: pos, zoom: v > 25 ? 14.8 : v > 12 ? 15.8 : 16.8, pitch: 55, bearing: brg,
    padding: { top: 300, bottom: 40, left: 0, right: 0 }, duration: 900, easing: t => t });
}

/* ---------- location ---------- */
function startLocation() {
  watchLocation((pos, c) => {
    state.userPos = pos;
    if (locMsg) { locMsg = false; banner(""); }
    if (!firstFix) { firstFix = true; if (map && !state.navOn && inRegion(...pos)) map.easeTo({ center: pos, zoom: Math.max(map.getZoom(), 10), duration: 700 }); }
    if (c && typeof c.speed === "number" && isFinite(c.speed)) {
      state.speed = c.speed; state.heading = c.heading;
      const mph = Math.round(c.speed * 2.23694);
      $("spdNum").textContent = mph;
      $("speed").style.display = state.navOn || mph >= 1 ? "flex" : "none";    // always visible while driving
      if (mph >= 5) speedLimitAt(pos, state.navOn && state.route ? (state.route.legs[0].steps[state.stepIdx - 1] || {}).name : "").then(lim => {
        state.limit = lim; const el = $("limit");
        el.style.display = lim ? "block" : "none"; el.textContent = lim || "";
        $("speed").classList.toggle("over", !!lim && mph > lim + 2);        // 2 mph of slack for GPS noise
      });
    }
    if (!userMarker) {
      const el = document.createElement("div"); el.className = "me";
      userMarker = new maplibregl.Marker({ element: el });
    }
    if (map) userMarker.setLngLat(pos).addTo(map);
    navUpdate();
  }, kind => locBanner(kind === "denied"
    ? "Location permission is off. In Android: Settings, Apps, Wayfare, Permissions, Location, then Allow."
    : "This device can't provide a location."));
}

/* ---------- search ---------- */
let timer, searchCtl;
const q = $("q"), results = $("results");
async function runSearch(submit) {
  if (searchCtl) searchCtl.abort();          // drop the previous request if still running
  searchCtl = new AbortController();
  try {
    const found = await searchPlaces(q.value, searchCtl.signal, { submit, near: state.userPos || (map ? [map.getCenter().lng, map.getCenter().lat] : null) });
    const t = q.value.trim().toLowerCase(), TAGID = { "amenity:fuel": "gas", "amenity:cafe": "coffee", "amenity:restaurant": "food", "amenity:fast_food": "food", "shop:supermarket": "grocery", "amenity:pharmacy": "pharm", "amenity:hospital": "er", "amenity:charging_station": "ev", "highway:rest_area": "rest", "tourism:hotel": "hotel", "amenity:bank": "atm" };
    const cm = !submit && t.length >= 3 ? CATEGORIES.find(c => TAGID[categoryTag(t)] === c.id || [c.label, c.title].some(w => w.toLowerCase().startsWith(t))) : null;
    results.innerHTML = (cm ? `<div data-cat="${cm.id}" class="catrow"><span>${icon("pin", "sm")} Search nearby: ${esc(cm.title)}</span><small>Nearest first</small></div>` : "") + found.map((p, i) => `<div data-i="${i}"><span>${esc(p.name)}</span><small>${miles(p.dist).toFixed(p.dist < 16000 ? 1 : 0)} mi</small></div>`).join("") || `<div class="dim">Nothing found in ${esc(REGION.name)}</div>`;
    results.style.display = "block";
    results.querySelectorAll("[data-cat]").forEach(n => n.onclick = () => { const c = CATEGORIES.find(x => x.id === n.dataset.cat); q.value = ""; runCat(c); });
    results.querySelectorAll("[data-i]").forEach(n => n.onclick = () => {
      const p = found[+n.dataset.i]; results.style.display = "none"; q.value = p.name.split(",")[0];
      setDest(p.lngLat, p.name);
    });
  } catch (e) { if (e.name !== "AbortError") { results.innerHTML = "<div class='dim'>Search failed. Press Enter to try again.</div>"; results.style.display = "block"; } }
}
q.addEventListener("keydown", e => { if (e.key === "Enter" && q.value.trim().length >= 2) { clearTimeout(timer); q.blur(); runSearch(true); } });
function focusRows() {
  const my = MP.load(store), rows = [];
  const rec = recents(), seen = new Set();
  my.saved.forEach(s => { seen.add(s.name); rows.push({ ...s, tag: "Saved", ic: "star" }); });
  rec.filter(r => !seen.has(r.name)).forEach(r => { seen.add(r.name); rows.push({ ...r, tag: "Recent", ic: "clock", rm: 1 }); });
  QUICK.filter(p => !seen.has(p.name)).forEach(p => rows.push({ ...p, tag: "Popular", ic: "pin" }));
  return { my, rows };
}
function showFocus() {
  if (q.value.trim()) return;
  const { my, rows } = focusRows();
  const slot = (k, label) => my[k] ? `<button data-slot="${k}" class="slot">${icon(k)}<b>${label}</b><small>${esc(my[k].name.split(",")[0])}</small></button>` : `<button data-slot="${k}" data-set="1" class="slot dimslot">${icon(k)}<b>${label}</b><small>Set</small></button>`;
  let lastTag = "";
  results.innerHTML = `<div class="slots">${slot("home", "Home")}${slot("work", "Work")}</div>` +
    rows.map((r, i) => `${r.tag !== lastTag ? `<div class="sechead">${(lastTag = r.tag) === "Popular" ? "Popular places" : r.tag === "Saved" ? "Saved" : "Recent"}</div>` : ""}<div data-r="${i}" class="rr">${icon(r.ic, "sm")}<span>${esc(r.name)}</span>${r.rm ? `<button class="rm" data-rm="${i}" aria-label="Remove">${icon("close", "sm")}</button>` : ""}</div>`).join("");
  results.style.display = "block";
  results.querySelectorAll("[data-slot]").forEach(n => n.onclick = () => {
    const k = n.dataset.slot;
    if (n.dataset.set) { state.pickFor = k; q.value = ""; q.placeholder = `Search for your ${k} address`; results.style.display = "none"; q.focus(); return; }
    results.style.display = "none"; q.blur(); setDest(my[k].lngLat, my[k].name);
  });
  results.querySelectorAll("[data-slot]:not([data-set])").forEach(n => { let t; n.addEventListener("touchstart", () => { t = setTimeout(() => { const k = n.dataset.slot; MP.clearSlot(store, k); drawSaved(); showFocus(); toast(`${k} cleared`); }, 800); }, { passive: true }); ["touchend", "touchmove"].forEach(e => n.addEventListener(e, () => clearTimeout(t), { passive: true })); });
  results.querySelectorAll("[data-rm]").forEach(n => n.onclick = ev => {
    ev.stopPropagation(); const r = rows[+n.dataset.rm];
    store.set("recent", JSON.stringify(recents().filter(x => x.name !== r.name))); showFocus();
  });
  results.querySelectorAll("[data-r]").forEach(n => n.onclick = () => { const r = rows[+n.dataset.r]; results.style.display = "none"; q.value = r.name.split(",")[0]; q.blur(); setDest(r.lngLat, r.name); });
}
q.addEventListener("focus", () => { document.body.classList.add("searching"); showFocus(); });
q.addEventListener("blur", () => setTimeout(() => document.body.classList.remove("searching"), 250));
q.addEventListener("input", () => {
  clearTimeout(timer);
  if (q.value.trim().length < 2) { results.style.display = "none"; return; }
  timer = setTimeout(() => runSearch(false), 350);      // Photon is meant for typing; still debounced and abortable
});

// One info card for everything you tap on the map (cameras, stations, incidents, signs, plate readers).
// It sits above the nav bar, always fits the screen, and Back closes it.
let feedTimer = null;
function openCard({ title, sub, body, lngLat }) {
  const f = $("feed");
  openLayer("card", () => { clearInterval(feedTimer); feedTimer = null; f.hidden = true; f.innerHTML = ""; });
  f.innerHTML = `<div class="handle"></div>
    <div class="fhead"><div><b>${esc(title)}</b>${sub ? `<small>${esc(sub)}</small>` : ""}</div>
      <button class="rb" id="feedClose" aria-label="Close">${icon("close")}</button></div><div class="fbody">${body}</div>`;
  f.hidden = false; f.scrollTop = 0;
  $("feedClose").onclick = () => closeLayer("card");
  if (lngLat) map.easeTo({ center: lngLat, offset: [0, -140], duration: 400 });
  return f;
}
const camSrc = p => `${p.url}${p.url.includes("?") ? "&" : "?"}t=${Date.now()}`;
function cameraPopup(p, lngLat) {
  const f = openCard({ title: p.name, sub: [p.route, p.milepoint && "Milepost " + p.milepoint].filter(Boolean).join(" · "), lngLat,
    body: p.url ? `<button class="fimg" id="feedOpen" aria-label="Open live view full screen"><img src="${esc(camSrc(p))}" alt="Live view: ${esc(p.name)}"></button>
      <div class="fmeta"><span id="feedMsg">Tap the picture for full screen. Updates every 20 seconds.</span></div>
      <div class="fmeta"><span>Camera courtesy of ODOT</span></div>` : `<div class="fmeta"><span>This camera has no image link.</span></div>` });
  const im = f.querySelector("img");
  if (!im) return;
  im.onerror = () => { const m = $("feedMsg"); if (m) m.textContent = "Couldn't load this camera. It may be offline."; };
  feedTimer = setInterval(() => { im.src = camSrc(p); }, 20000);
  $("feedOpen").onclick = () => openViewer(p);
}
// Full-screen camera window: pinch-free zoom by tapping the picture, Back or the close button returns to the card.
let viewTimer = null;
function openViewer(p) {
  const v = $("viewer");
  openLayer("viewer", () => { clearInterval(viewTimer); viewTimer = null; v.hidden = true; v.innerHTML = ""; });
  v.innerHTML = `<header><button class="rb" id="viewClose" aria-label="Close full screen">${icon("close")}</button><div><b>${esc(p.name)}</b><small>${esc([p.route, p.milepoint && "Milepost " + p.milepoint].filter(Boolean).join(" · "))}</small></div></header>
    <div class="vpane" id="vpane"><img id="vimg" src="${esc(camSrc(p))}" alt="Live view: ${esc(p.name)}"></div>
    <footer><span id="viewMsg">Tap the picture to zoom. Updates every 20 seconds.</span><a href="${esc(p.url)}" target="_blank" rel="noopener">Open in browser</a></footer>`;
  v.classList.remove("zoom"); v.hidden = false;
  $("viewClose").onclick = () => closeLayer("viewer");
  const im = $("vimg");
  im.onclick = () => v.classList.toggle("zoom");
  im.onerror = () => { const m = $("viewMsg"); if (m) m.textContent = "Couldn't load this camera. It may be offline."; };
  viewTimer = setInterval(() => { im.src = camSrc(p); }, 20000);
}

// The page itself must never scroll or slide: pin it back if the WebView tries (focus, popups, expanding sheets).
const pin = () => { if (window.scrollX || window.scrollY) window.scrollTo(0, 0); document.documentElement.scrollTop = 0; document.body.scrollTop = 0; };
window.addEventListener("scroll", pin, { passive: true });
if (window.visualViewport) window.visualViewport.addEventListener("scroll", pin);

/* ---------- boot ---------- */
async function boot() {
  $("chips").innerHTML = `<button data-home="1">${icon("home", "sm")}Home</button>` + CATEGORIES.map(c => `<button data-c="${c.id}">${esc(c.label)}</button>`).join("");
  $("chips").querySelector("[data-home]").onclick = () => {
    const h = MP.load(store).home;
    if (h) { setDest(h.lngLat, h.name); return; }
    state.pickFor = "home"; q.value = ""; q.placeholder = "Search for your home address"; q.focus();
  };
  $("chips").querySelectorAll("button[data-c]").forEach(b => b.onclick = () => { const c = CATEGORIES.find(x => x.id === b.dataset.c); if (cat && cat.id === c.id) closeCat(); else runCat(c); });
  // "Search this area": appears when you pan the map while a category is open.
  $("areaBtn").onclick = () => runCat(cat, [map.getCenter().lng, map.getCenter().lat]);

  document.querySelectorAll("nav button").forEach(b => b.onclick = () => show(b.dataset.v));
  const toggle = (id, layers) => { let on = true; $(id).onclick = e => { on = !on; e.currentTarget.classList.toggle("on", on); layers.forEach(l => map.setLayoutProperty(l, "visibility", on ? "visible" : "none")); }; };
  toggle("lyInc", ["inc"]); toggle("lyFire", ["fire", "fireperim-fill", "fireperim-line"]); toggle("lyWx", ["nws-fill", "nws-line"]); toggle("lyCam", ["cam"]); toggle("lyRw", ["rwis", "dms"]);
  $("lyMe").onclick = () => { startLocation(); if (state.userPos) map.flyTo({ center: state.userPos, zoom: 13 }); else { locBanner("Finding your location…"); setTimeout(() => { if (!state.userPos && locMsg) locBanner("Still looking. GPS can take a minute indoors, try near a window."); }, 12000); } };
  const muteUi = () => { $("dbMute").classList.toggle("off", !voiceOn); $("dbMute").innerHTML = `<svg class="ic"><use href="#i-${voiceOn ? "vol" : "mute"}"/></svg>`; };
  muteUi();
  $("dbMute").onclick = () => { voiceOn = !voiceOn; store.set("voice", voiceOn ? "on" : "off"); if (!voiceOn) { try { speechSynthesis.cancel(); } catch (e) { /* ignore */ } } muteUi(); };
  $("overview").onclick = () => {
    if (!state.route) return; follow = false; $("recenter").style.display = "flex";
    const cs = state.route.geometry.coordinates, bb = cs.reduce((b, c) => [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[0]), Math.max(b[3], c[1])], [180, 90, -180, -90]);
    map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: { top: 200, bottom: 200, left: 40, right: 40 }, pitch: 0, bearing: 0, duration: 700 });
  };
  $("recenter").onclick = () => { follow = true; $("recenter").style.display = "none"; navUpdate(); };
  $("turnEnd").onclick = $("dbExit").onclick = () => { stopNav(); sheet.style.display = "block"; };

  $("key").value = store.get("tc_key"); $("eiaKey").value = store.get("eia_key");
  $("proxy").value = store.get("tc_proxy");

  const mapReady = createMap({
    onIncidentClick: (p, lngLat) => openCard({ title: sentence(p.title), sub: KINDS[p.kind] || "", lngLat, body: `<div class="pl">${esc(clean(p.detail)) || "<span class='dim'>No more details.</span>"}</div>` }),
    onFoundClick: i => { if (cat) pickFound(i); },
    onSavedClick: (i, kind) => { const my = MP.load(store), s = kind === "home" ? my.home : kind === "work" ? my.work : my.saved[i]; if (s && !state.navOn) setDest(s.lngLat, s.name); },
    onPoiClick: (p, lngLat) => {
      const rows = [["Type", p.label], p.maker && ["Maker", p.maker], p.owner && ["Run by", p.owner], p.maxspeed && ["Posted limit", p.maxspeed],
        p.dir && ["Faces", p.dir.replace(/^(\d+)$/, "$1°")], p.ctype && ["Camera", p.ctype], p.since && ["Since", p.since]].filter(Boolean);
      const about = { flock: "Reads license plates of passing vehicles. Records are held by the operator.", alpr: "Reads license plates of passing vehicles. Records are held by the operator.",
        speed: "Automated speed enforcement. Slow to the posted limit.", red: "Photographs vehicles that run a red light." }[p.kind] || "";
      openCard({ title: p.name || p.label, sub: p.label, lngLat,
        body: `<div class="facts">${factRows(rows.map(([k, v]) => [esc(k), esc(v)]))}</div>${about ? `<div class="dim small" style="margin-top:8px">${esc(about)}</div>` : ""}<div class="dim small">Mapped by volunteers on OpenStreetMap, so it may be incomplete.</div><button class="btn primary" id="poiGo" style="margin-top:10px">Directions</button>` });
      $("poiGo").onclick = () => { closeLayer("card", true); setDest([lngLat.lng, lngLat.lat], p.name || p.label); };
    },
    onStationClick: (p, lngLat) => {
      const s = (p.kind === "dms" ? state.dms : state.rwis).find(x => String(x.id) === String(p.id));
      if (!s) return;
      let body;
      if (s.kind === "dms") body = s.msg ? signLines(s).map(l => `<div class="pl">${esc(l)}</div>`).join("") : "<span class='dim'>Sign is blank</span>";
      else {
        const rep = nearest(state.reports, [s.lon, s.lat], 6000);
        body = `<div class="facts">${factRows([...rwisFacts(s), ...(rep ? reportFacts(rep) : [])].map(([k, v]) => [esc(k), esc(v)]))}</div>` +
          (s.icy ? `<div class="chip-warn" style="margin-top:8px">${icon("temp", "sm")}Freezing: watch for ice</div>` : "") + (rep && rep.chains ? `<div class="chip-warn chip-bad" style="margin-top:8px">${icon("alert", "sm")}Chains or traction tires required</div>` : "");
      }
      openCard({ title: s.name, sub: s.route || "", lngLat, body });
    },
    onFireClick: (p, lngLat) => {
      const f = state.fires.find(x => x.id === p.id) || p, rx = f.kind === "rx";
      const rows = [["Size", fmtAcres(f.acres)], ["Contained", f.contained == null ? "Not reported" : f.contained + "%"], f.county && ["County", f.county + " County"],
        f.since && ["Reported", new Date(f.since).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })], f.cause && f.cause !== "Undetermined" && ["Cause", f.cause]].filter(Boolean);
      openCard({ title: f.name, sub: rx ? "Prescribed burn" : "Wildfire", lngLat,
        body: `<div class="facts">${factRows(rows.map(([k, v]) => [esc(k), esc(v)]))}</div>${f.note ? `<div class="pl" style="margin-top:8px">${esc(f.note)}</div>` : ""}
          <div class="dim small" style="margin-top:8px">${rx ? "A planned burn. Expect smoke and slower traffic nearby." : "Fires move fast. Check your county sheriff or Oregon Emergency Management for evacuation levels."} Data: NIFC, updated every 30 minutes.</div>` });
    },
    onCameraClick: (p, lngLat) => cameraPopup(p, lngLat),
    onRouteClick: i => { if (!state.navOn && state.routes) selectRoute(i, false); },
    onMapClick: lngLat => { if (!state.navOn) setDest(lngLat, "Dropped pin"); }
  });
  // Debug boxes fill in when opened
  $("dbgBox").addEventListener("toggle", e => { if (e.target.open) Object.keys(dbg).forEach(writeDebug); });
  window.addEventListener("popstate", e => {
    if (silent) { silent--; return; }
    const l = layers.pop(); if (l) { l.close(); return; }
    show((e.state && e.state.v) || "map", false);
  });

  // Show what we already know instantly, then refresh. Polling pauses while the app is hidden.
  const cachedInc = cacheGet("incidents", CACHE_TTL.incidents);
  if (cachedInc) state.incidents = cachedInc;
  const incPoll = poll(refreshIncidents, POLL.incidents);
  const camPoll = poll(() => refreshCameras(false), 6 * 3600 * 1000);
  poll(refreshNws, POLL.nws);
  poll(refreshFires, 30 * 60000);
  const rwPoll = poll(refreshRwis, POLL2.rwis), dmPoll = poll(refreshDms, POLL2.dms), rpPoll = poll(refreshReports, POLL2.rwis);
  poll(refreshPois, 24 * 3600 * 1000);
  renderPoiPanel();
  // Map type tiles (Default / Satellite / Terrain)
  const mtSel = t => document.querySelectorAll("#mapTypes .mt").forEach(b => b.classList.toggle("on", b.dataset.t === t));
  mtSel(store.get("maptype_ui") || localStorage.getItem("maptype") || "default");
  document.querySelectorAll("#mapTypes .mt").forEach(b => b.onclick = () => { setMapType(b.dataset.t); mtSel(b.dataset.t); });
  // Speed badge: drag it anywhere, hold it to close it (bring it back with Speed in Map details).
  speedUi();
  const layersOpen = on => { $("poiPanel").style.display = on ? "block" : "none"; $("lyPoi").classList.toggle("on", on); };
  $("lyPoi").onclick = () => layersOpen($("poiPanel").style.display !== "block");
  $("poiClose").onclick = () => layersOpen(false);
  q.addEventListener("focus", () => layersOpen(false));
  // Keep the location button just above the bottom sheet, like Google Maps.
  if (window.ResizeObserver) new ResizeObserver(() => { const h = sheet.style.display === "none" ? 0 : sheet.offsetHeight; document.documentElement.style.setProperty("--sheetH", h + "px"); }).observe(sheet);
  new MutationObserver(() => { const h = sheet.style.display === "none" ? 0 : sheet.offsetHeight; document.documentElement.style.setProperty("--sheetH", h + "px"); }).observe(sheet, { attributes: true, attributeFilter: ["style"] });
  loadHereWeather();
  // Data requests above run while the map is still loading; push everything onto it as soon as it is ready.
  await mapReady; window.__map = map;   // handy for tests and debugging
  drawSaved();
  map.on("dragend", () => { if (cat && catCenter && haversine(catCenter, [map.getCenter().lng, map.getCenter().lat]) > 1500) $("areaBtn").style.display = "block"; });
  // Compass: appears when the map is rotated or tilted, tap to point north again.
  const compass = () => { const b = map.getBearing(), p = map.getPitch(), el = $("compass"); if (!el) return; el.style.display = Math.abs(b) > 1 || (p > 1 && !state.navOn) ? "flex" : "none"; $("compassIc").style.transform = `rotate(${-b}deg)`; };
  map.on("rotate", compass); map.on("pitch", compass);
  $("compass").onclick = () => map.easeTo({ bearing: 0, pitch: 0, duration: 400 });
  map.on("dragstart", ev => { if (state.navOn && ev.originalEvent) { follow = false; $("recenter").style.display = "flex"; } });
  setData("inc", incidentsGeoJson(state.incidents)); setData("cam", camerasGeoJson(state.cameras));
  showPois();
  setData("rwis", incidentsGeoJson(state.rwis)); setData("dms", incidentsGeoJson(state.dms));
  if (state.nwsGeo) setData("nws", state.nwsGeo);
  applyFilter();
  startLocation();     // permission prompt + blue dot right away

  const ENDPOINTS = ["Incidents", "Cctv/Inventory", "v2/Rwis/Inventory", "v2/Rwis/Status", "Dms/Inventory", "Dms/Status", "RW/Reports"];
  const showApiInfo = () => {
    const d = getApiDef();
    if (!d) { $("apiInfo").textContent = "Using the built-in TripCheck settings."; return; }
    const have = p => d.paths.some(x => x.toLowerCase() === "/" + p.toLowerCase());
    const missing = ENDPOINTS.filter(p => !have(p));
    $("apiInfo").innerHTML = `Imported <b>${esc(d.title)}</b> ${esc(d.version)}: ${d.paths.length} endpoints, key header <code>${esc(d.keyHeader || "default")}</code>.` +
      (missing.length ? ` Not in this file, so skipped: ${esc(missing.join(", "))}.` : " All features the app uses are present.") + ` <a href="#" id="apiReset">Reset</a>`;
    $("apiReset").onclick = e => { e.preventDefault(); clearApiDef(); showApiInfo(); };
  };
  showApiInfo();
  $("pickApi").onclick = () => $("apiFile").click();
  $("pasteKey").onclick = async () => {
    try {
      const C = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Clipboard;     // the Android WebView blocks navigator.clipboard
      const t = String(C ? ((await C.read()).value || "") : await navigator.clipboard.readText()).trim();
      if (!t) throw new Error("empty");
      $("key").value = t; $("key").type = "text";
    } catch (e) { $("key").focus(); alert("The clipboard is empty or can't be read. Copy the key first, or long-press the key box and choose Paste."); }
  };
  $("apiFile").onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const d = parseApiFile(await f.text()); saveApiDef(d); showApiInfo();
      if (d.key) { $("key").value = d.key; store.set("tc_key", d.key); $("apiInfo").innerHTML += " <b>Key found in the file and filled in.</b>"; }
      else $("apiInfo").innerHTML += " This file only names the key header; it holds no key. Use <b>Paste key</b> above.";
    }
    catch (err) { $("apiInfo").textContent = "Couldn't read that file: " + (err.message || err); }
    e.target.value = "";
  };

  $("save").onclick = () => {
    store.set("tc_key", $("key").value.trim()); store.set("eia_key", $("eiaKey").value.trim()); eia = null; store.set("tc_proxy", $("proxy").value.trim());
    show("map"); incPoll.now(); rwPoll.now(); dmPoll.now(); rpPoll.now(); refreshCameras(true);
  };

  const native = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform();
  if (!native && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
boot();
