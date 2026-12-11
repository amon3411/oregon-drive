import { NWS_ALERTS_URL } from "./config.js";

// National Weather Service active alerts for Oregon. No API key needed.
export async function loadNws() {
  const r = await fetch(NWS_ALERTS_URL, { headers: { Accept: "application/geo+json" } });
  const j = await r.json();
  const feats = j.features || [];
  return {
    list: feats.map(f => ({
      id: f.id,
      headline: f.properties.headline || f.properties.event,
      severity: f.properties.severity,
      area: f.properties.areaDesc
    })),
    geojson: {
      type: "FeatureCollection",
      features: feats.filter(f => f.geometry).map(f => ({ type: "Feature", properties: {}, geometry: f.geometry }))
    }
  };
}
