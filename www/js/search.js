import { NOMINATIM_URL, REGION } from "./config.js";

// Place search limited to the service area (free Nominatim; keep requests infrequent).
export async function searchPlaces(text) {
  const [[w, s], [e, n]] = REGION.bounds;
  const url = `${NOMINATIM_URL}?format=jsonv2&limit=6&countrycodes=us&bounded=1&viewbox=${w},${n},${e},${s}&q=${encodeURIComponent(text)}`;
  const j = await (await fetch(url)).json();
  return j.map(p => ({ name: p.display_name, lngLat: [+p.lon, +p.lat] }));
}
