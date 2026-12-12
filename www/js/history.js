import { store } from "./store.js";

// Local incident history. Each refresh counts which ~1 km cells had an incident, at most once per cell per day.
// After a few weeks this shows where trouble keeps happening. Stays on the phone, capped in size.
const KEY = "hist1", MAX_CELLS = 400;
const cell = (lat, lon) => `${lat.toFixed(2)},${lon.toFixed(2)}`;
const day = () => Math.floor(Date.now() / 86400000);

function load() { try { return JSON.parse(store.get(KEY)) || {}; } catch (e) { return {}; } }

export function record(incidents) {
  const h = load(), d = day();
  incidents.forEach(x => {
    const c = cell(x.lat, x.lon), e = h[c] || (h[c] = { n: 0, last: 0, kinds: {}, title: x.title });
    if (e.last === d) return;                // once per day per cell
    e.n++; e.last = d; e.kinds[x.kind] = (e.kinds[x.kind] || 0) + 1; e.title = x.title;
  });
  const keys = Object.keys(h);
  if (keys.length > MAX_CELLS) keys.sort((a, b) => h[a].n - h[b].n).slice(0, keys.length - MAX_CELLS).forEach(k => delete h[k]);
  store.set(KEY, JSON.stringify(h));
}

// Cells that showed up on 3 or more different days, worst first.
export function hotspots(limit = 8) {
  const h = load();
  return Object.entries(h).filter(([, e]) => e.n >= 3).sort((a, b) => b[1].n - a[1].n).slice(0, limit).map(([c, e]) => {
    const [lat, lon] = c.split(",").map(Number);
    const top = Object.entries(e.kinds).sort((a, b) => b[1] - a[1])[0][0];
    return { lat, lon, days: e.n, kind: top, title: e.title };
  });
}
