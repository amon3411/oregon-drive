# TripCheck notes

- Portal and keys: https://apiportal.odot.state.or.us (free; sign up, subscribe to the TripCheck Data API).
- Auth: send the key as the `Ocp-Apim-Subscription-Key` header.
- Confirmed endpoint: `GET https://api.odot.state.or.us/tripcheck/Incidents` (optional `RouteId` and `EventTypeId` filters appear in public examples). Refreshes about every 2 minutes.
- Other resources ODOT lists (paths NOT yet confirmed): Local Incidents, Camera Inventory, Message Sign Inventory/Status, RWIS Inventory/Status (road weather stations). Road and Weather Reports (chain and traction tire requirements) is listed on tripcheck.com/Pages/API.
- The exact JSON field names are unconfirmed. `normalizeIncidents()` in `www/js/tripcheck.js` guesses by key name. After the first real fetch, open **Settings → debug**, copy the response, and tighten the parser (and add a fixture to `test/`).
- ODOT asks that cameras and data be credited, for example "Camera courtesy of ODOT".
