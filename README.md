# Wayfare

A travel app for Oregon with a danger rating for every route, live road cameras, and Flock and speed camera locations. (Formerly Oregon Drive; the repo and app ID keep the old name so updates still install over it.)

A Google-Maps-style drive app for Oregon, starting with the **Bend, Eugene and Newport** area (US-20 / OR-126 / OR-22).
It shows live ODOT TripCheck incidents and National Weather Service alerts, finds routes, warns you about incidents
near your route, and gives spoken turn-by-turn directions.

Built as a plain web app (`www/`) wrapped into an Android app with [Capacitor](https://capacitorjs.com).

## Install on your phone

1. Push this repo to GitHub (see below). GitHub Actions builds the APK automatically.
2. On your phone, open the repo's **Releases** page, tap **Latest build**, then tap `OregonDrive.apk`.
3. Android will ask to allow installs from your browser the first time. Allow it, then open the app.
4. Get a free TripCheck key at https://apiportal.odot.state.or.us (sign up, subscribe to the TripCheck Data API) and paste it in the app under **Settings**.

## Develop

```bash
npm install
npm run dev        # http://localhost:8080 in a desktop browser
npm test           # unit tests
npm run sync       # copy web files into the Android project
npm run apk:debug  # build the APK locally (needs Android SDK + JDK 21)
```

In a desktop browser the TripCheck call may be blocked by CORS. The Android app doesn't have this problem
(`CapacitorHttp` makes requests natively). For browser use, deploy `api/tripcheck.js` to Vercel as a proxy.

## Layout

| Path | What it is |
| --- | --- |
| `www/` | The app. `index.html`, `css/app.css`, and ES modules in `js/` |
| `www/js/config.js` | Service area, map style, quick destinations, endpoints. Start here to expand the region |
| `www/js/tripcheck.js` | TripCheck client and incident parser |
| `www/js/routing.js`, `search.js`, `nws.js`, `location.js`, `map.js`, `main.js` | Routing, search, weather alerts, GPS, map layers, wiring |
| `android/` | Generated Android project (committed so CI can build it) |
| `api/tripcheck.js` | Optional Vercel proxy for browser use |
| `test/` | Unit tests |
| `docs/` | Architecture, TripCheck notes, roadmap |
| `assets/` | Source icons. `npm run icons` regenerates the Android icons |

## Publish to GitHub

```bash
git remote add origin https://github.com/<you>/oregon-drive.git
git push -u origin main
```

Then open the **Actions** tab and wait for "Android APK" to finish (a few minutes).

## Credits

Map data © OpenStreetMap contributors, tiles by OpenFreeMap. Incidents courtesy of ODOT TripCheck. Alerts from the National Weather Service.
Routing uses the public OSRM demo server, which is for testing only.
