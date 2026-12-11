import { REGION } from "./config.js";

export function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

export function inRegion(lon, lat) {
  const [[w, s], [e, n]] = REGION.bounds;
  return lon >= w && lon <= e && lat >= s && lat <= n;
}

export const miles = m => m / 1609.344;

export function fmtDist(m) {
  const ft = m * 3.28084;
  return ft < 1000 ? `${Math.max(50, Math.round(ft / 50) * 50)} ft` : `${miles(m).toFixed(1)} mi`;
}

export function fmtTime(s) {
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

// Great-circle distance in meters between two [lon, lat] points.
export function haversine(a, b) {
  const R = 6371000, t = Math.PI / 180;
  const dLat = (b[1] - a[1]) * t, dLon = (b[0] - a[0]) * t;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
