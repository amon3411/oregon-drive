import { TC_BASE } from "./config.js";
import { store } from "./store.js";
import { inRegion } from "./util.js";

// Fetch a TripCheck endpoint. In the Android app, CapacitorHttp makes fetch() native, so there is no CORS problem.
// In a plain browser you may need the optional proxy (see api/tripcheck.js).
export async function tcFetch(path) {
  const key = store.get("tc_key"), proxy = store.get("tc_proxy");
  if (proxy) {
    const r = await fetch(`${proxy}${proxy.includes("?") ? "&" : "?"}path=${encodeURIComponent(path)}`);
    if (!r.ok) throw new Error("Proxy returned " + r.status);
    return r.json();
  }
  if (!key) throw new Error("NO_KEY");
  const r = await fetch(TC_BASE + path, { headers: { "Ocp-Apim-Subscription-Key": key, "Cache-Control": "no-cache" } });
  if (!r.ok) throw new Error(r.status === 401 ? "TripCheck rejected the API key (401)" : "TripCheck returned " + r.status);
  return r.json();
}

// The exact JSON field names are not confirmed yet (see docs/TRIPCHECK.md), so this walks each record,
// picks the first plausible lat/lon pair, and picks text fields by name. Tighten once real data is seen.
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
      kind: /clos/.test(all) ? "closure" : "incident"
    });
  });
  return out;
}

export async function loadIncidents() {
  const raw = await tcFetch("Incidents");
  return { raw, incidents: normalizeIncidents(raw).filter(x => inRegion(x.lon, x.lat)) };
}
