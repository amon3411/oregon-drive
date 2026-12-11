import { QUICK, POLL, CACHE_TTL, REGION } from "./config.js";
import { store, state } from "./store.js";
import { esc, inRegion, haversine, fmtDist, fmtTime, miles } from "./util.js";
import { loadIncidents, loadCameras } from "./tripcheck.js";
import { loadNws } from "./nws.js";
import { searchPlaces } from "./search.js";
import { fetchRoute, instruction, incidentsNearRoute } from "./routing.js";
import { watchLocation, keepAwake } from "./location.js";
import { createMap, map, setData, point, incidentsGeoJson, camerasGeoJson } from "./map.js";
import { poll, cacheGet, cacheSet } from "./net.js";

const $ = id => document.getElementById(id);
const sheet = $("sheet"), turnEl = $("turn");
const BEND = [-121.3153, 44.0582];
const icon = (name, cls = "") => `<svg class="ic ${cls}"><use href="#i-${name}"/></svg>`;
let userMarker, spoken = {}, updatedAt = null;

/* ---------- small UI helpers ---------- */
function banner(msg) { $("bannerTxt").textContent = msg || ""; $("banner").style.display = msg ? "flex" : "none"; }
function show(view) {
  document.querySelectorAll(".view").forEach(n => n.classList.toggle("on", n.id === view));
  document.querySelectorAll("nav button").forEach(b => b.classList.toggle("on", b.dataset.v === view));
  if (view === "vAlerts") renderAlerts();
}
function say(text) { try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(text)); } catch (e) { /* ignore */ } }

/* ---------- data refresh (each returns false on failure so polling backs off) ---------- */
async function refreshIncidents() {
  try {
    const { raw, incidents, total } = await loadIncidents();
    $("debug").textContent = JSON.stringify(raw, null, 1).slice(0, 4000);
    state.incidents = incidents;
    cacheSet("incidents", incidents);
    updatedAt = new Date();
    setData("inc", incidentsGeoJson(incidents));
    banner(total === 0 && JSON.stringify(raw).length > 500 ? "TripCheck answered, but the incident format wasn't recognized. See Settings, Debug." : "");
    renderAlerts();
    return true;
  } catch (e) {
    if (e.message === "NO_KEY") banner("Add your TripCheck API key in Settings to see incidents and cameras.");
    else if (e instanceof TypeError) banner("Can't reach TripCheck right now. In a browser, CORS may block it: use the proxy.");
    else banner(e.message);
    return false;
  }
}

async function refreshNws() {
  try {
    const { list, geojson } = await loadNws();
    state.nws = list; setData("nws", geojson); renderAlerts();
    return true;
  } catch (e) { return false; }
}

async function refreshCameras(force = false) {
  if (!force) {
    const c = cacheGet("cameras", CACHE_TTL.cameras);
    if (c && c.length) { state.cameras = c; setData("cam", camerasGeoJson(c)); return true; }   // list changes daily: no network
  }
  try {
    const { raw, cameras } = await loadCameras();
    $("debugCam").textContent = JSON.stringify(raw, null, 1).slice(0, 3000);
    state.cameras = cameras;
    if (cameras.length) cacheSet("cameras", cameras);
    setData("cam", camerasGeoJson(cameras));
    return true;
  } catch (e) { $("debugCam").textContent = String(e.message || e); return false; }
}

function alertRow(ico, kind, title, sub, i) {
  return `<div class="item" ${i === undefined ? "" : `data-i="${i}"`}><span class="ico ${kind}">${icon(ico)}</span><div><div class="t">${esc(title)}</div><div class="s">${esc(sub)}</div></div></div>`;
}
function renderAlerts() {
  const el = $("alertList");
  let h = `<div class="section">Weather</div>`;
  h += state.nws.length ? state.nws.map(a => alertRow("wx", /severe|extreme/i.test(a.severity) ? "bad" : "warn", a.headline, (a.area || "").slice(0, 140))).join("") : `<div class="empty">No active weather alerts.</div>`;
  h += `<div class="section">Road incidents</div>`;
  h += state.incidents.length ? state.incidents.map((x, i) => alertRow(x.kind === "closure" ? "block" : "cone", x.kind === "closure" ? "bad" : "warn", x.title, x.detail, i)).join("") : `<div class="empty">No incidents reported, or TripCheck isn't connected yet.</div>`;
  el.innerHTML = h;
  el.querySelectorAll("[data-i]").forEach(n => n.onclick = () => {
    const x = state.incidents[+n.dataset.i]; show("map"); map.flyTo({ center: [x.lon, x.lat], zoom: 13 });
  });
  $("alertSub").textContent = `${REGION.name}${updatedAt ? " · updated " + updatedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""}`;
}

/* ---------- destination and route ---------- */
function setDest(lngLat, name) {
  state.dest = { lngLat, name };
  setData("dest", point(lngLat));
  const [first, ...rest] = name.split(",");
  sheet.style.display = "block";
  sheet.innerHTML = `<div class="handle"></div><div class="title">${esc(first)}</div>${rest.length ? `<div class="sub">${esc(rest.slice(0, 3).join(","))}</div>` : ""}
    <div class="actions"><button class="btn primary" id="goRoute">${icon("nav")}Directions</button><button class="btn" id="clear">Clear</button></div>`;
  $("goRoute").onclick = getRoute;
  $("clear").onclick = clearAll;
  map.flyTo({ center: lngLat, zoom: Math.max(map.getZoom(), 11) });
}

function clearAll() {
  stopNav(); state.dest = null; state.route = null; sheet.style.display = "none"; $("q").value = "";
  setData("dest"); setData("route");
}

async function getOrigin() {
  startLocation();
  for (let i = 0; i < 25 && !state.userPos; i++) await new Promise(r => setTimeout(r, 100));   // wait up to 2.5 s for a first fix
  return state.userPos && inRegion(...state.userPos) ? state.userPos : BEND;   // outside the service area: start from Bend so it's testable anywhere
}

async function getRoute() {
  sheet.innerHTML = `<div class="handle"></div><div class="sub">Finding route…</div>`;
  const from = await getOrigin();
  try {
    state.route = await fetchRoute(from, state.dest.lngLat);
    const coords = state.route.geometry.coordinates;
    setData("route", { type: "Feature", properties: {}, geometry: state.route.geometry });
    map.fitBounds(coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0])),
      { padding: { top: 130, bottom: 240, left: 40, right: 40 } });
    const hits = incidentsNearRoute(state.route, state.incidents);
    const via = (state.route.legs[0].steps.find(s => s.name && s.distance > 20000) || {}).name;
    sheet.innerHTML = `<div class="handle"></div>
      <div class="eta"><b>${fmtTime(state.route.duration)}</b><span>(${miles(state.route.distance).toFixed(0)} mi)</span></div>
      <div class="sub">Fastest route${via ? " via " + esc(via) : ""}${from === BEND ? " · starting from Bend" : ""}</div>
      ${hits.length ? `<div class="chip-warn">${icon("cone")}${hits.length} incident${hits.length > 1 ? "s" : ""} near route</div>` : ""}
      <div class="actions"><button class="btn primary" id="startNav">${icon("nav")}Start</button><button class="btn" id="clear">Clear</button></div>`;
    $("startNav").onclick = startNav;
    $("clear").onclick = clearAll;
  } catch (e) {
    sheet.innerHTML = `<div class="handle"></div><div class="sub">${esc(e.message)}</div><div class="actions"><button class="btn" id="clear">Clear</button></div>`;
    $("clear").onclick = clearAll;
  }
}

/* ---------- turn-by-turn ---------- */
function startNav() {
  if (!state.route) return;
  state.navOn = true; state.stepIdx = 1; spoken = {};
  sheet.style.display = "none"; turnEl.style.display = "flex";
  const first = state.route.legs[0].steps[0];
  $("turnDist").textContent = ""; $("turnTxt").textContent = first ? instruction(first) : "Start";
  say($("turnTxt").textContent);
  keepAwake(true);
  startLocation();
}
function stopNav() {
  state.navOn = false; turnEl.style.display = "none"; keepAwake(false);
  try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
}
function navUpdate() {
  if (!state.navOn || !state.userPos) return;
  const steps = state.route.legs[0].steps;
  while (state.stepIdx < steps.length - 1 && haversine(state.userPos, steps[state.stepIdx].maneuver.location) < 30) state.stepIdx++;
  const s = steps[state.stepIdx]; if (!s) return;
  const d = haversine(state.userPos, s.maneuver.location);
  $("turnDist").textContent = `In ${fmtDist(d)}`; $("turnTxt").textContent = instruction(s);
  if (d < 450 && !spoken[state.stepIdx]) { spoken[state.stepIdx] = 1; say(`In ${fmtDist(d)}, ${instruction(s)}`); }
  if (s.maneuver.type === "arrive" && d < 40) { say("You have arrived"); stopNav(); }
  map.easeTo({ center: state.userPos, zoom: Math.max(map.getZoom(), 15), duration: 600 });
}

/* ---------- location ---------- */
function startLocation() {
  watchLocation(pos => {
    state.userPos = pos;
    if (!userMarker) {
      const el = document.createElement("div"); el.className = "me";
      userMarker = new maplibregl.Marker({ element: el });
    }
    userMarker.setLngLat(pos).addTo(map);
    navUpdate();
  }, () => banner("Location is off. Allow it in Android settings to get directions from where you are."));
}

/* ---------- search ---------- */
let timer, searchCtl;
const q = $("q"), results = $("results");
q.addEventListener("input", () => {
  clearTimeout(timer);
  if (q.value.trim().length < 3) { results.style.display = "none"; return; }
  timer = setTimeout(async () => {
    if (searchCtl) searchCtl.abort();          // drop the previous request if still running
    searchCtl = new AbortController();
    try {
      const found = await searchPlaces(q.value, searchCtl.signal);
      results.innerHTML = found.map((p, i) => `<div data-i="${i}">${esc(p.name)}</div>`).join("") || `<div class="dim">Nothing found in ${esc(REGION.name)}</div>`;
      results.style.display = "block";
      results.querySelectorAll("[data-i]").forEach(n => n.onclick = () => {
        const p = found[+n.dataset.i]; results.style.display = "none"; q.value = p.name.split(",")[0];
        setDest(p.lngLat, p.name);
      });
    } catch (e) { if (e.name !== "AbortError") { results.innerHTML = "<div class='dim'>Search failed</div>"; results.style.display = "block"; } }
  }, 450);   // be polite to the free Nominatim service
});

/* ---------- boot ---------- */
async function boot() {
  $("chips").innerHTML = QUICK.map((p, i) => `<button data-i="${i}">${esc(p.name)}</button>`).join("");
  $("chips").querySelectorAll("button").forEach(b => b.onclick = () => { const p = QUICK[+b.dataset.i]; q.value = p.name; results.style.display = "none"; setDest(p.lngLat, p.name); });

  document.querySelectorAll("nav button").forEach(b => b.onclick = () => show(b.dataset.v));
  const toggle = (id, layers) => { let on = true; $(id).onclick = e => { on = !on; e.currentTarget.classList.toggle("on", on); layers.forEach(l => map.setLayoutProperty(l, "visibility", on ? "visible" : "none")); }; };
  toggle("lyInc", ["inc"]); toggle("lyWx", ["nws-fill", "nws-line"]); toggle("lyCam", ["cam"]);
  $("lyMe").onclick = () => { startLocation(); if (state.userPos) map.flyTo({ center: state.userPos, zoom: 13 }); else banner("Waiting for a location fix…"); };
  $("turnEnd").onclick = () => { stopNav(); sheet.style.display = "block"; };

  $("key").value = store.get("tc_key");
  $("proxy").value = store.get("tc_proxy");

  await createMap({
    onIncidentClick: (p, lngLat) => new maplibregl.Popup().setLngLat(lngLat)
      .setHTML(`<b>${esc(p.title)}</b><div class="dim small">${esc(p.detail)}</div>`).addTo(map),
    onCameraClick: (p, lngLat) => {
      const img = p.url ? `<img src="${esc(p.url)}${p.url.includes("?") ? "&" : "?"}t=${Date.now()}" alt="${esc(p.name)}" style="width:100%;border-radius:8px;margin-top:8px;background:#000;min-height:80px">` : `<div class="dim small">No image link for this camera</div>`;
      new maplibregl.Popup({ maxWidth: "280px" }).setLngLat(lngLat)
        .setHTML(`<b>${esc(p.name)}</b><div class="dim small">${esc(p.route)}${p.milepoint ? " · MP " + esc(p.milepoint) : ""}</div>${img}<div class="dim small" style="margin-top:6px">Camera courtesy of ODOT</div>`).addTo(map);
    },
    onMapClick: lngLat => setDest(lngLat, "Dropped pin")
  });

  // Show what we already know instantly, then refresh. Polling pauses while the app is hidden.
  const cachedInc = cacheGet("incidents", CACHE_TTL.incidents);
  if (cachedInc) { state.incidents = cachedInc; setData("inc", incidentsGeoJson(cachedInc)); }
  const incPoll = poll(refreshIncidents, POLL.incidents);
  const camPoll = poll(() => refreshCameras(false), 6 * 3600 * 1000);
  poll(refreshNws, POLL.nws);

  $("save").onclick = () => {
    store.set("tc_key", $("key").value.trim()); store.set("tc_proxy", $("proxy").value.trim());
    show("map"); incPoll.now(); refreshCameras(true);
  };

  const native = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform();
  if (!native && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
boot();
