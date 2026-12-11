# Architecture

- **No framework, no bundler.** `www/` is static HTML, CSS and native ES modules. MapLibre is copied from `node_modules` into `www/vendor` by `npm run build`.
- **Capacitor** wraps `www/` in an Android WebView. `CapacitorHttp` is enabled in `capacitor.config.json`, which routes `fetch()` through native code so TripCheck calls aren't blocked by CORS.
- **State** lives in `store.js` (`state` object plus a localStorage wrapper). The API key is stored on the phone only.
- **Data flow:** `main.js` refreshes TripCheck and NWS every 2 minutes, writes GeoJSON into map sources (`map.js`), and re-renders the Alerts tab.
- **Routing and navigation:** OSRM returns a route with steps. `main.js` follows GPS fixes (`location.js`), advances steps within 30 m, and speaks the next step at 450 m using the WebView's speech synthesis.
- **Region:** one config object (`REGION` in `config.js`) drives the map limits, search area, and incident filter.

## Known limits

- OSRM and Nominatim are free public demo services. Replace them (self-hosted Valhalla or a paid router/geocoder) before sharing the app widely.
- No rerouting if you leave the route, no live traffic speeds, no offline maps yet. See `ROADMAP.md`.
