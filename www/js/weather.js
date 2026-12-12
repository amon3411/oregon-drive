import { fetchJson, cacheGet, cacheSet } from "./net.js";

// NWS forecast for a point. Two calls (point lookup, then forecast); the result is cached 30 minutes
// per ~2 km cell so moving the pin around doesn't hammer the API.
export async function forecastAt([lon, lat]) {
  const key = `wx:${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cacheGet(key, 30 * 60000);
  if (hit) return hit;
  const hdr = { headers: { Accept: "application/geo+json" } };
  const pt = await fetchJson(`https://api.weather.gov/points/${lat.toFixed(4)},${lon.toFixed(4)}`, hdr);
  const fc = await fetchJson(pt.properties.forecastHourly, hdr);
  const p = (fc.properties.periods || []).slice(0, 12);
  if (!p.length) throw new Error("No forecast");
  const now = p[0];
  const out = {
    place: (pt.properties.relativeLocation && pt.properties.relativeLocation.properties.city) || "",
    temp: now.temperature, unit: now.temperatureUnit, short: now.shortForecast, wind: now.windSpeed,
    rain: (now.probabilityOfPrecipitation && now.probabilityOfPrecipitation.value) || 0,
    next: p.filter((_, i) => i % 3 === 0).slice(0, 4).map(x => ({
      t: new Date(x.startTime).toLocaleTimeString([], { hour: "numeric" }), temp: x.temperature, short: x.shortForecast
    })),
    // Cold + wet is the combination that matters for Cascade passes.
    icy: now.temperature <= 34 && /snow|sleet|rain|freez|shower/i.test(now.shortForecast)
  };
  cacheSet(key, out);
  return out;
}
