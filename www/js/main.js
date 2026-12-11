import { QUICK, REFRESH_MS, REGION } from "./config.js";
import { store, state } from "./store.js";
import { esc, inRegion, haversine, fmtDist, fmtTime, miles } from "./util.js";
import { loadIncidents, loadCameras } from "./tripcheck.js";
import { loadNws } from "./nws.js";
import { searchPlaces } from "./search.js";
import { fetchRoute, instruction, incidentsNearRoute } from "./routing.js";
import { watchLocation, keepAwake } from "./location.js";
import { createMap, map, setData, point, incidentsGeoJson, camerasGeoJson } from "./map.js";

const $ = id => document.getElementById(id);
const sheet = $("sheet"), turnEl = $("turn");
const BEND = [-121.3153, 44.0582];
let userMarker, spoken = {};

/* ---------- small UI helpers ---------- */
function banner(msg) { const b = $("banner"); b.textContent = msg || ""; b.style.display = msg ? "block" : "none"; }
function show(view) {
  document.querySelectorAll(".view").forEach(n => n.classList.toggle("on", n.id === view));
  document.querySelectorAll("nav button").forEach(b => b.classList.toggle("on", b.dataset.v === view));
  if (view === "vAlerts") renderAlerts();
}
function say(text) { try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(text)); } catch (e) { /* ignore */ } }

/* ---------- data refresh ---------- */
async function refreshIncidents() {
  try {
    const { raw, incidents } = await loadIncidents();
    $("debug").textContent = JSON.stringify(raw, null, 1).slice(0, 4000);
    state.incidents = incidents;
    banner(incidents.length ? "" : "TripCheck connected, but no incidents were readable. See Settings → debug.");
  } catch (e) {
    state.incidents = [];
    if (e.message === "NO_KEY") banner("Add your TripCheck API key in Settings to see incidents.");
    else if (e instanceof TypeError) banner("Couldn't reach TripCheck. If this is a browser (not the app), CORS is blocking it: use the proxy.");
    else banner(e.message);
  }
  setData("inc", incidentsGeoJson(state.incidents));
}
async function refreshNws() {
  try { const { list, geojson } = await loadNws(); state.nws = list; setData("nws", geojson); }
  catch (e) { state.nws = []; }
}
async function refreshCameras() {
  try {
    const { raw, cameras } = await loadCameras();
    $("debugCam").textContent = JSON.stringify(raw, null, 1).slice(0, 3000);
    state.cameras = cameras;
    setData("cam", camerasGeoJson(cameras));
  } catch (e) { state.cameras = []; $("debugCam").textContent = String(e.message || e); }
}
async function refreshAll() { await Promise.all([refreshIncidents(), refreshNws()]); renderAlerts(); }

function renderAlerts() {
  let h = "";
  state.nws.forEach(a => {
    const sev = /severe|extreme/i.test(a.severity) ? "bad" : "warn";
    h += `<div class="item"><span class="tag ${sev}">${esc(a.severity || "Alert")}</span><b>${esc(a.headline)}</b><div class="dim small">${esc((a.area || "").slice(0, 160))}</div></div>`;
  });
  state.incidents.forEach((x, i) => {
    h += `<div class="item" data-i="${i}"><span class="tag ${x.kind === "closure" ? "bad" : "warn"}">${x.kind}</span><b>${esc(x.title)}</b><div class="dim small">${esc(x.detail)}</div></div>`;
  });
  const el = $("alertList");
  el.innerHTML = h || "Nothing active right now, or TripCheck isn't connected yet.";
  el.querySelectorAll("[data-i]").forEach(n => n.onclick = () => {
    const x = state.incidents[+n.dataset.i]; show("map"); map.flyTo({ center: [x.lon, x.lat], zoom: 13 });
  });
}

/* ---------- destination and route ---------- */
function setDest(lngLat, name) {
  state.dest = { lngLat, name };
  setData("dest", point(lngLat));
  sheet.style.display = "block";
  sheet.innerHTML = `<h3>${esc(name.split(",").slice(0, 2).join(","))}</h3>
    <div class="row"><button class="btn" id="goRoute">Directions</button><button class="btn sec" id="clear">Clear</button></div>`;
  $("goRoute").onclick = getRoute;
  $("clear").onclick = clearAll;
  map.flyTo({ center: lngLat, zoom: Math.max(map.getZoom(), 11) });
}

function clearAll() {
  stopNav(); state.dest = null; state.route = null; sheet.style.display = "none";
  setData("dest"); setData("route");
}

function getOrigin() {
  return new Promise(res => {
    if (state.userPos && inRegion(...state.userPos)) return res(state.userPos);
    res(BEND);   // outside the service area (or no GPS yet): start from Bend so the app is testable anywhere
  });
}

async function getRoute() {
  sheet.innerHTML = "<div class='dim'>Finding route…</div>";
  const from = await getOrigin();
  try {
    state.route = await fetchRoute(from, state.dest.lngLat);
    const coords = state.route.geometry.coordinates;
    setData("route", { type: "Feature", properties: {}, geometry: state.route.geometry });
    map.fitBounds(coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0])),
      { padding: { top: 120, bottom: 220, left: 40, right: 40 } });
    const hits = incidentsNearRoute(state.route, state.incidents);
    const fromNote = from === BEND ? `<div class="dim small">Starting from Bend (no GPS fix in the service area).</div>` : "";
    sheet.innerHTML = `<h3>${fmtTime(state.route.duration)} · ${miles(state.route.distance).toFixed(1)} mi</h3>
      <div class="dim">${hits.length ? `${hits.length} TripCheck incident${hits.length > 1 ? "s" : ""} near this route` : "No reported incidents near this route"}</div>${fromNote}
      <div class="row"><button class="btn" id="startNav">Start</button><button class="btn sec" id="clear">Clear</button></div>`;
    $("startNav").onclick = startNav;
    $("clear").onclick = clearAll;
  } catch (e) {
    sheet.innerHTML = `<div class="dim">${esc(e.message)}</div><div class="row"><button class="btn sec" id="clear">Clear</button></div>`;
    $("clear").onclick = clearAll;
  }
}

/* ---------- turn-by-turn ---------- */
function startNav() {
  if (!state.route) return;
  state.navOn = true; state.stepIdx = 1; spoken = {};
  sheet.style.display = "none"; turnEl.style.display = "block";
  const first = state.route.legs[0].steps[0];
  turnEl.textContent = first ? instruction(first) : "Start";
  say(turnEl.textContent);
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
  turnEl.textContent = `${fmtDist(d)} · ${instruction(s)}`;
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
let timer;
const q = $("q"), results = $("results");
q.addEventListener("input", () => {
  clearTimeout(timer);
  if (q.value.trim().length < 3) { results.style.display = "none"; return; }
  timer = setTimeout(async () => {
    try {
      const found = await searchPlaces(q.value);
      results.innerHTML = found.map((p, i) => `<div data-i="${i}">${esc(p.name)}</div>`).join("") || `<div class="dim">Nothing found in ${esc(REGION.name)}</div>`;
      results.style.display = "block";
      results.querySelectorAll("[data-i]").forEach(n => n.onclick = () => {
        const p = found[+n.dataset.i]; results.style.display = "none"; q.value = p.name.split(",")[0];
        setDest(p.lngLat, p.name);
      });
    } catch (e) { results.innerHTML = "<div class='dim'>Search failed</div>"; results.style.display = "block"; }
  }, 450);
});

/* ---------- boot ---------- */
async function boot() {
  $("chips").innerHTML = QUICK.map((p, i) => `<button data-i="${i}">${esc(p.name)}</button>`).join("");
  $("chips").querySelectorAll("button").forEach(b => b.onclick = () => { const p = QUICK[+b.dataset.i]; q.value = p.name; setDest(p.lngLat, p.name); });

  document.querySelectorAll("nav button").forEach(b => b.onclick = () => show(b.dataset.v));
  let showInc = true, showWx = true;
  $("lyInc").onclick = e => { showInc = !showInc; e.currentTarget.classList.toggle("off", !showInc); map.setLayoutProperty("inc", "visibility", showInc ? "visible" : "none"); };
  $("lyWx").onclick = e => { showWx = !showWx; e.currentTarget.classList.toggle("off", !showWx);
    ["nws-fill", "nws-line"].forEach(l => map.setLayoutProperty(l, "visibility", showWx ? "visible" : "none")); };
  let showCam = true;
  $("lyCam").onclick = e => { showCam = !showCam; e.currentTarget.classList.toggle("off", !showCam); map.setLayoutProperty("cam", "visibility", showCam ? "visible" : "none"); };
  $("lyMe").onclick = () => { startLocation(); if (state.userPos) map.flyTo({ center: state.userPos, zoom: 13 }); else banner("Waiting for a location fix…"); };

  $("key").value = store.get("tc_key");
  $("proxy").value = store.get("tc_proxy");
  $("save").onclick = () => { store.set("tc_key", $("key").value.trim()); store.set("tc_proxy", $("proxy").value.trim()); show("map"); refreshAll(); refreshCameras(); };

  await createMap({
    onIncidentClick: (p, lngLat) => new maplibregl.Popup().setLngLat(lngLat)
      .setHTML(`<b>${esc(p.title)}</b><br><span class="dim">${esc(p.detail)}</span>`).addTo(map),
    onCameraClick: (p, lngLat) => {
      const img = p.url ? `<img src="${esc(p.url)}${p.url.includes("?") ? "&" : "?"}t=${Date.now()}" alt="${esc(p.name)}" style="width:100%;border-radius:6px;margin-top:6px;background:#000;min-height:80px">` : `<div class="dim">No image link for this camera</div>`;
      new maplibregl.Popup({ maxWidth: "280px" }).setLngLat(lngLat)
        .setHTML(`<b>${esc(p.name)}</b><div class="dim small">${esc(p.route)} ${p.milepoint ? "· MP " + esc(p.milepoint) : ""}</div>${img}<div class="dim small">Camera courtesy of ODOT</div>`).addTo(map);
    },
    onMapClick: lngLat => setDest(lngLat, "Dropped pin")
  });

  refreshAll();
  refreshCameras();
  setInterval(refreshAll, REFRESH_MS);
  setInterval(refreshCameras, 6 * 3600 * 1000);   // the camera list only changes daily

  const native = window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform();
  if (!native && "serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
boot();
