# Testing

| Command | What it checks | Needs |
|---|---|---|
| `npm test` | Parsers, route ranking and snapping, hazards ahead, API-file import (fast, no browser) | Node |
| `npm run e2e` | The real app in headless Chromium: boot, Alerts, TripCheck errors, search, route choices, a simulated drive (car, turn distance, crash-ahead banner, reroute), dark mode | `pip install playwright && playwright install chromium` |
| `npm run check` | Both | both |

Both run on every push (`.github/workflows/android.yml` runs the unit tests; `e2e.yml` runs the browser tests and keeps screenshots).

## How the browser tests work
`test/e2e/run.py` serves `www/`, blocks every outside host and answers with fixtures (TripCheck, OSRM, Photon, Nominatim). The test moves the fake GPS along a route with `app.gps(...)`. Screenshots land in `test/e2e/out/`.

Add a scenario: write a function `def my_case(pw):` using `Net()` + `App(pw, net)` and add it to `SCENARIOS`.

## What these cannot cover
Real GPS, voice, Android permissions, the native HTTP plugin, live TripCheck field names, map tiles. Check those on the phone after installing (Settings, Debug shows the last real responses).
