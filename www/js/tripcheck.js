import { TC_BASE } from "./config.js";
import { store } from "./store.js";
import { fetchJson } from "./net.js";
import { inRegion } from "./util.js";

// Fetch a TripCheck endpoint. In the Android app, CapacitorHttp makes fetch() native, so there is no CORS problem.
// In a plain browser you may need the optional proxy (see api/tripcheck.js).
export async function tcFetch(path) {
  const key = store.get("tc_key"), proxy = store.get("tc_proxy");
  if (proxy) return fetchJson(`${proxy}${proxy.includes("?") ? "&" : "?"}path=${encodeURIComponent(path)}`);
  if (!key) throw new Error("NO_KEY");
  try {
    return await fetchJson(TC_BASE + path, { headers: { "Ocp-Apim-Subscription-Key": key } });
  } catch (e) {
    if (e.status === 401 || e.status === 403) throw new Error("TripCheck rejected the API key");
    throw e;
  }
}

// The exact JSON field names are not confirmed yet (see docs/TRIPCHECK.md), so this walks each record,
// picks the first plausible lat/lon pair, and picks text fields by name. Tighten once real data is seen.
// Sort an incident into a category from its text. Police has no live feed of its own: it only appears
// when ODOT's own incident text mentions it.
export const KINDS = {
  crash: "Crashes", closure: "Closures", police: "Police", weather: "Chains and snow", work: "Road work", incident: "Other"
};
export function classify(text) {
  if (/crash|collision|accident|disabled veh|stalled|overturn|rollover|spill/.test(text)) return "crash";
  if (/clos(ed|ure)|blocked|detour/.test(text)) return "closure";
  if (/police|law enforcement|state police|\bosp\b|sheriff|officer/.test(text)) return "police";
  if (/chain|snow|ice|icy|slick|fog|flood|wind|traction|winter/.test(text)) return "weather";
  if (/construction|maintenance|paving|work zone|lane (closure|restriction)|flagger|roadwork|road work/.test(text)) return "work";
  return "incident";
}

export function normalizeIncidents(raw) {
  let list = Array.isArray(raw) ? raw : (raw && (raw.incidents || raw.Incidents || raw.data)) || [];
  if (!Array.isArray(list)) list = Object.values(raw || {}).find(Array.isArray) || [];
  const out = [];
  list.forEach((rec, i) => {
    const nums = {}, strs = {};
    (function walk(o, path) {
      if (o && typeof o === "object") { for (const k in o) walk(o[k], k); return; }
      if (typeof o === "number") nums[path] = o;
      else if (typeof o === "string") {
        strs[path] = o;
        if (/^-?\d+(\.\d+)?$/.test(o)) nums[path] = parseFloat(o);
      }
    })(rec, "");
    const latK = Object.keys(nums).find(k => /lat/i.test(k) && nums[k] > 30 && nums[k] < 50);
    const lonK = Object.keys(nums).find(k => /(lon|lng)/i.test(k) && nums[k] < -100 && nums[k] > -130);
    if (!latK || !lonK) return;
    const pick = re => { const k = Object.keys(strs).find(k => re.test(k) && strs[k].trim()); return k ? strs[k].trim() : ""; };
    const all = JSON.stringify(rec).toLowerCase();
    out.push({
      id: pick(/id$/i) || String(i),
      lat: nums[latK], lon: nums[lonK],
      title: pick(/headline|event.?type|type.?name|incident.?type|location.?name/i) || "Incident",
      detail: pick(/comment|description|detail|impact|message/i) || pick(/route|highway|location/i),
      kind: classify(all)
    });
  });
  return out;
}

export async function loadIncidents() {
  const raw = await tcFetch("Incidents");
  return { raw, incidents: normalizeIncidents(raw).filter(x => inRegion(x.lon, x.lat)) };
}

// ---- Cameras (ODOT CCTV inventory) ----
// Fields per the ODOT schema: device-id, device-name, latitude, longitude, route-id, milepoint, cctv-url, last-update-time.
// Path is the best guess from the portal ("Camera Inventory"); the second entry is a fallback spelling.
export const CAMERA_PATHS = ["Cctv/Inventory", "CCTV/Inventory"];

// Find the first array of objects that look like camera records, wherever it sits in the response.
export function findRecords(raw) {
  if (Array.isArray(raw) && raw.length && typeof raw[0] === "object") return raw;
  if (raw && typeof raw === "object") {
    for (const k in raw) {
      const v = raw[k];
      if (Array.isArray(v) && v.length && typeof v[0] === "object") return v;
      const inner = (v && typeof v === "object") ? findRecords(v) : null;
      if (inner && inner.length) return inner;
    }
  }
  return [];
}

export function normalizeCameras(raw) {
  const out = [];
  findRecords(raw).forEach((rec, i) => {
    const get = (...keys) => { for (const k of keys) if (rec[k] !== undefined && rec[k] !== null && rec[k] !== "") return rec[k]; return ""; };
    const lat = parseFloat(get("latitude", "Latitude", "lat"));
    const lon = parseFloat(get("longitude", "Longitude", "lon", "lng"));
    let url = String(get("cctv-url", "cctvUrl", "url") || "").trim();
    if (!isFinite(lat) || !isFinite(lon)) return;
    if (!/^https?:\/\//i.test(url)) url = "";
    url = url.replace(/^http:\/\/(www\.)?tripcheck\.com/i, "https://tripcheck.com");   // the app only loads https images
    out.push({
      id: String(get("device-id", "deviceId", "id") || i),
      name: String(get("device-name", "deviceName", "name") || "Camera"),
      route: String(get("route-id", "routeId", "hwy-id") || ""),
      milepoint: String(get("milepoint", "milePoint") || ""),
      url, lat, lon
    });
  });
  return out;
}

export async function loadCameras() {
  let lastErr;
  for (const path of CAMERA_PATHS) {
    try {
      const raw = await tcFetch(path);
      return { raw, cameras: normalizeCameras(raw).filter(c => inRegion(c.lon, c.lat)) };
    } catch (e) { lastErr = e; if (e.message === "NO_KEY") throw e; }
  }
  throw lastErr;
}
