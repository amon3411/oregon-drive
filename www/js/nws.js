import { NWS_ALERTS_URL } from "./config.js";
import { fetchJson } from "./net.js";

// National Weather Service active alerts for Oregon. No API key needed.
export async function loadNws() {
  const j = await fetchJson(NWS_ALERTS_URL, { headers: { Accept: "application/geo+json" } });
  const feats = j.features || [];
  return {
    list: feats.map(f => ({
      id: f.id,
      headline: f.properties.headline || f.properties.event,
      event: f.properties.event || "",
      severity: f.properties.severity,
      area: f.properties.areaDesc
    })),
    geojson: {
      type: "FeatureCollection",
      features: feats.filter(f => f.geometry).map(f => ({ type: "Feature", properties: {}, geometry: f.geometry }))
    }
  };
}
