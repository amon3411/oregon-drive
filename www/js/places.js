// Home, Work and starred places, kept on the phone (like Google Maps "Saved").
const KEY = "myplaces";
export function load(store) { try { const p = JSON.parse(store.get(KEY)); return { home: p.home || null, work: p.work || null, saved: p.saved || [] }; } catch (e) { return { home: null, work: null, saved: [] }; } }
const put = (store, p) => store.set(KEY, JSON.stringify(p));
const same = (a, b) => a && b && Math.abs(a.lngLat[0] - b.lngLat[0]) < 0.0004 && Math.abs(a.lngLat[1] - b.lngLat[1]) < 0.0004;
export function setSlot(store, slot, name, lngLat) { const p = load(store); p[slot] = { name, lngLat }; put(store, p); return p; }
export function clearSlot(store, slot) { const p = load(store); p[slot] = null; put(store, p); return p; }
export function isSaved(store, lngLat) { return load(store).saved.some(s => same(s, { lngLat })); }
export function toggleSaved(store, name, lngLat) {
  const p = load(store), at = p.saved.findIndex(s => same(s, { lngLat }));
  if (at >= 0) p.saved.splice(at, 1); else p.saved.unshift({ name, lngLat });
  p.saved = p.saved.slice(0, 100); put(store, p); return at < 0;
}
// Everything to draw on the map, with a kind for colouring.
export function mapPoints(p) {
  const f = [], add = (s, kind, i) => s && f.push({ type: "Feature", properties: { kind, i }, geometry: { type: "Point", coordinates: s.lngLat } });
  add(p.home, "home", -1); add(p.work, "work", -2); p.saved.forEach((s, i) => add(s, "star", i));
  return { type: "FeatureCollection", features: f };
}
export const shareUrl = (name, [lng, lat]) => `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lng.toFixed(6)}#map=16/${lat.toFixed(5)}/${lng.toFixed(5)}`;
