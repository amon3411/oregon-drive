import { fetchJson, cacheGet, cacheSet } from "./net.js";

// Posted speed limit from OpenStreetMap via the free Overpass API. Looked up at most every ~10 s while moving,
// and remembered per ~200 m cell so repeat drives cost nothing. Many rural roads have no maxspeed tag: then no sign.
const ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
let lastAt = 0, lastCell = "", lastValue = null, busy = false;

// "45 mph", "45", "50 km/h", "none" to mph number or null.
export function parseMaxspeed(v) {
  const m = String(v || "").match(/^\s*(\d+)\s*(mph|km\/h|kmh)?\s*$/i);
  if (!m) return null;
  const n = +m[1];
  return /km/i.test(m[2] || "") ? Math.round(n * 0.621371) : n;     // OSM default unit is km/h, but US data uses "xx mph"
}

// Choose the best way: one whose name matches the current road, else the biggest road class nearby.
const RANK = { motorway: 6, trunk: 5, primary: 4, secondary: 3, tertiary: 2, unclassified: 1, residential: 1 };
export function pickLimit(elements, roadName = "") {
  const ways = (elements || []).filter(e => e.tags && e.tags.maxspeed && parseMaxspeed(e.tags.maxspeed) !== null);
  if (!ways.length) return null;
  const byName = roadName && ways.find(w => (w.tags.name || w.tags.ref || "").toLowerCase() === roadName.toLowerCase());
  const best = byName || ways.sort((a, b) => (RANK[b.tags.highway] || 0) - (RANK[a.tags.highway] || 0))[0];
  return parseMaxspeed(best.tags.maxspeed);
}

export async function speedLimitAt([lon, lat], roadName = "") {
  const cell = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  if (cell === lastCell) return lastValue;
  const hit = cacheGet("sl:" + cell, 30 * 24 * 3600000);
  if (hit !== null) { lastCell = cell; lastValue = hit.v; return lastValue; }
  if (busy || Date.now() - lastAt < 10000) return lastValue;       // be gentle with a free service
  busy = true; lastAt = Date.now();
  try {
    const q = `[out:json][timeout:6];way(around:25,${lat},${lon})["highway"]["maxspeed"];out tags 8;`;
    let j, err;
    for (const ep of ENDPOINTS) { try { j = await fetchJson(`${ep}?data=${encodeURIComponent(q)}`, { timeout: 8000 }); break; } catch (e) { err = e; } }
    if (!j) throw err;
    lastValue = pickLimit(j.elements, roadName); lastCell = cell;
    cacheSet("sl:" + cell, { v: lastValue });
    return lastValue;
  } catch (e) { return lastValue; } finally { busy = false; }
}
