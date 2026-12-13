"""End-to-end tests: the real app in headless Chromium with every outside service stubbed.

Run:  npm run e2e            (needs: pip install playwright && playwright install chromium)
Output: pass/fail per scenario, screenshots in test/e2e/out/
No network and no GPS hardware needed: the TripCheck, NWS, OSRM, Photon and Nominatim replies are
fixtures below, and the phone's GPS is moved along the route by the test.
"""
import os, re, subprocess, sys, time, traceback
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
WWW = os.path.join(HERE, "..", "..", "www")
OUT = os.path.join(HERE, "out"); os.makedirs(OUT, exist_ok=True)
PORT = 8137

# ---------- fixtures ----------
A = [-121.3153, 44.0582]; B = [-121.8667, 44.4254]          # Bend -> near Sisters/Santiam
def lerp(t): return [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]
def line(n=60): return {"type": "LineString", "coordinates": [lerp(i / (n - 1)) for i in range(n)]}
def step(name, dist, loc, t="turn", mod="left"): return {"name": name, "distance": dist, "maneuver": {"type": t, "modifier": mod, "location": loc}}
MID = lerp(0.5)
ROUTE_FAST = {"duration": 3600, "distance": 90000, "geometry": line(),
              "legs": [{"steps": [step("US 20", 45000, A, "depart"), step("OR 126", 45000, MID, "turn", "right"), step("", 0, B, "arrive")]}]}
ROUTE_ALT = {"duration": 4500, "distance": 110000, "geometry": {"type": "LineString", "coordinates": [A, [-121.9, 44.1]]},
             "legs": [{"steps": [step("OR 22", 110000, A, "depart"), step("", 0, [-121.9, 44.1], "arrive")]}]}
def incidents(at):
    return {"incidents": [{"incident-id": "1", "headline": "Two vehicle crash", "comments": "crash blocking lane",
                           "location": {"location-name": "US 20", "start-location": {"start-lat": at[1], "start-long": at[0]}}}]}
PHOTON = {"features": [{"geometry": {"coordinates": [-121.31, 44.06]}, "properties": {"name": "Bend", "state": "Oregon"}}]}
NOMI = [{"display_name": "Bend, Oregon", "lon": "-121.31", "lat": "44.06"}]

class Net:
    """Records which outside services the app called, and lets a test change what they return."""
    def __init__(self): self.hits = []; self.osrm_status = 200; self.fires = False; self.tc_status = 200; self.inc = incidents(lerp(0.62)); self.routes = [ROUTE_FAST, ROUTE_ALT]; self.photon = PHOTON
    def handler(self, r):
        u = r.request.url; self.hits.append(u)
        if "odot.state" in u:
            if self.tc_status != 200: return r.fulfill(status=self.tc_status, body="{}")
            if "cctv" in u.lower(): return r.fulfill(json={"cctv": [{"device-id": "7", "device-name": "OR126 at Test", "route-id": "OR126", "milepoint": "12.3", "latitude": lerp(0.4)[1], "longitude": lerp(0.4)[0], "cctv-url": "https://tripcheck.com/RoadCams/cams/test.jpg"}]})
            return r.fulfill(json=self.inc if "Incidents" in u and "Metadata" not in u else {})
        if "routing.openstreetmap.de" in u: self.hits.append("FALLBACK " + u); return r.fulfill(json={"routes": self.routes})
        if "osrm" in u:
            if self.osrm_status != 200: return r.fulfill(status=self.osrm_status, json={"message": "Forbidden"})
            return r.fulfill(json={"routes": self.routes})
        if "eia.gov" in u:
            return r.fulfill(json={"response": {"data": [
                {"period": "2026-12-07", "area-name": "U.S.", "value": "3.10"},
                {"period": "2026-12-07", "area-name": "West Coast (PADD 5) Except California", "value": "3.62"}]}})
        if "arcgis" in u:
            if "Perimeters" in u: return r.fulfill(json={"type": "FeatureCollection", "features": []})
            if not self.fires: return r.fulfill(json={"type": "FeatureCollection", "features": []})
            return r.fulfill(json={"type": "FeatureCollection", "features": [
                {"type": "Feature", "geometry": {"type": "Point", "coordinates": lerp(0.3)}, "properties": {"IncidentName": "TEST CREEK", "IncidentTypeCategory": "WF", "IncidentSize": 2500, "PercentContained": 20, "POOCounty": "Linn", "FireDiscoveryDateTime": 1780000000000}},
                {"type": "Feature", "geometry": {"type": "Point", "coordinates": lerp(0.8)}, "properties": {"IncidentName": "OLD FIRE", "IncidentTypeCategory": "WF", "IncidentSize": 90, "PercentContained": 100}}]})
        if "overpass" in u:
            if "ALPR" in u or "speed_camera" in u:
                p = lerp(0.52)    # a speed camera on the route, a gas station in town
                return r.fulfill(json={"elements": [
                    {"type": "node", "id": 9, "lon": p[0], "lat": p[1], "tags": {"highway": "speed_camera", "maxspeed": "45"}},
                    {"type": "node", "id": 11, "lon": A[0] + 0.02, "lat": A[1], "tags": {"man_made": "surveillance", "surveillance:type": "ALPR", "manufacturer": "Flock Safety", "operator": "Test PD", "camera:direction": "90"}},
                    {"type": "node", "id": 10, "lon": A[0] + 0.01, "lat": A[1], "tags": {"amenity": "fuel", "name": "Test Gas"}}]})
            if "maxspeed" in u: return r.fulfill(json={"elements": []})
            if "around" in u:
                return r.fulfill(json={"elements": [
                    {"type": "node", "id": 20, "lon": A[0] + 0.01, "lat": A[1], "tags": {"amenity": "fuel", "name": "Test Gas", "opening_hours": "24/7", "addr:street": "Main St", "addr:housenumber": "10"}},
                    {"type": "node", "id": 21, "lon": A[0] + 0.05, "lat": A[1], "tags": {"amenity": "fuel", "name": "Far Gas"}}]})
            return r.fulfill(json={"elements": []})
        if "photon" in u: return r.fulfill(json=self.photon)
        if "nominatim" in u: return r.fulfill(json=NOMI)
        return r.abort()
    def count(self, s): return sum(1 for h in self.hits if s in h)

EXTERNAL = re.compile(r"https://[^/]*(openfreemap|osrm|nominatim|photon|weather\.gov|odot\.state|openstreetmap|overpass|api\.eia\.gov|nationalmap\.gov|arcgis\.com)")

class App:
    def __init__(self, pw, net, at=A, dark=False):
        self.net = net
        self.browser = pw.chromium.launch()
        self.ctx = self.browser.new_context(viewport={"width": 390, "height": 800}, device_scale_factor=2,
                                            geolocation={"latitude": at[1], "longitude": at[0], "accuracy": 8},
                                            permissions=["geolocation"], color_scheme="dark" if dark else "light")
        self.page = self.ctx.new_page(); self.errors = []
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.add_init_script("localStorage.setItem('tc_key','test-key')")
        self.page.route(EXTERNAL, net.handler)
        self.page.goto(f"http://localhost:{PORT}/index.html"); self.page.wait_for_timeout(2500)
    def gps(self, lonlat, speed=None):
        self.ctx.set_geolocation({"latitude": lonlat[1], "longitude": lonlat[0], "accuracy": 8}); self.page.wait_for_timeout(1500)
    def shot(self, name): self.page.screenshot(path=os.path.join(OUT, name + ".png"))
    def text(self, sel): return self.page.inner_text(sel)
    def visible(self, sel): return self.page.is_visible(sel)
    def route_to_sisters(self):
        self.page.click("#q"); self.page.wait_for_timeout(300)
        self.page.click('#results [data-r]:has-text("Santiam Pass")'); self.page.wait_for_timeout(500)
        self.page.click("#goRoute"); self.page.wait_for_timeout(3000)
    def close(self): self.browser.close()

def ok(cond, msg):
    if not cond: raise AssertionError(msg)

# ---------- scenarios ----------
def boot(pw):
    net = Net(); a = App(pw, net)
    ok(a.page.query_selector("#map canvas") or a.page.query_selector(".maplibregl-canvas"), "map canvas missing")
    ok(not a.errors, f"JS errors: {a.errors}")
    ok(net.count("odot.state") > 0, "TripCheck was never called")
    a.page.click('nav button[data-v="vAlerts"]'); a.page.wait_for_timeout(600)
    ok("crash" in a.text("#vAlerts").lower(), "incident missing from Alerts")
    a.shot("boot-alerts"); a.close()

def settings_links(pw):
    net = Net(); a = App(pw, net)
    a.page.click('nav button[data-v="vSettings"]'); a.page.wait_for_timeout(300)
    hrefs = a.page.eval_on_selector_all("#vSettings .hint a", "els => els.map(e => e.href + '|' + e.target)")
    ok(any(h.startswith("https://apiportal.odot.state.or.us/") and h.endswith("|_blank") for h in hrefs), f"ODOT portal link missing: {hrefs}")
    ok(any("eia.gov/opendata" in h for h in hrefs), f"EIA link missing: {hrefs}")
    a.shot("settings"); a.close()

def tripcheck_error(pw):
    net = Net(); net.tc_status = 500; a = App(pw, net)
    a.page.click('nav button[data-v="vSettings"]'); a.page.wait_for_timeout(300)
    a.page.click('#dbgBox summary'); a.page.wait_for_timeout(300)
    ok("500" in a.text("#debug"), "debug box should show the HTTP 500, got: " + a.text("#debug"))
    ok(not a.errors, f"JS errors: {a.errors}"); a.shot("tripcheck-500"); a.close()

def search(pw):
    net = Net(); a = App(pw, net)
    a.page.fill("#q", "ben"); a.page.wait_for_timeout(900)
    ok(net.count("photon") == 1 and net.count("nominatim") == 0, "typing must use Photon only")
    ok("Bend" in a.text("#results"), "Photon result not shown")
    a.page.press("#q", "Enter"); a.page.wait_for_timeout(800)
    ok(net.count("nominatim") == 1, "Enter should use Nominatim"); a.close()

def route_choices(pw):
    net = Net(); a = App(pw, net); a.route_to_sisters()
    ok(a.page.locator(".routes button").count() == 2, "expected two route choices")
    ok(a.page.locator(".routes button .dg").count() == 2, "each route needs a danger label")
    ok("/100" in a.text(".drate") and "risk" in a.text(".drate").lower(), "danger meter missing: " + a.text(".drate"))
    ok(a.page.locator(".rlabel.dg-low, .rlabel.dg-moderate, .rlabel.dg-high, .rlabel.dg-severe").count() >= 1, "map bubbles lack danger class")
    a.shot("routes"); a.close()

def camera_feed(pw):
    net = Net(); a = App(pw, net)
    a.page.wait_for_timeout(800)
    a.page.evaluate("""() => { const m = window.__map, c = m.project([%f, %f]); m.fire('click', { point: c, lngLat: {lng: %f, lat: %f}, originalEvent: {} }); }""" % (lerp(0.4)[0], lerp(0.4)[1], lerp(0.4)[0], lerp(0.4)[1]))
    a.page.wait_for_timeout(500)
    ok(a.visible("#feed") and "OR126 at Test" in a.text("#feed"), "camera card did not open: " + a.text("#feed"))
    box = a.page.evaluate("(() => { const r = document.querySelector('#feed').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom, innerWidth, innerHeight]; })()")
    ok(box[0] >= 0 and box[1] <= box[4] + 0.5 and box[2] >= 0, f"camera card off screen: {box}")
    ok(a.page.evaluate("document.documentElement.scrollWidth <= innerWidth && scrollY === 0"), "page slid or scrolled sideways")
    a.shot("camera-feed")
    a.page.click("#feedOpen"); a.page.wait_for_timeout(300)
    ok(a.visible("#viewer") and a.visible("#viewClose"), "full-screen camera window did not open")
    a.shot("camera-viewer")
    a.page.go_back(); a.page.wait_for_timeout(300)
    ok(not a.visible("#viewer") and a.visible("#feed"), "Back should close the full-screen window and keep the card")
    a.page.go_back(); a.page.wait_for_timeout(300)
    ok(not a.visible("#feed"), "Back should close the camera card")
    a.page.evaluate("() => { const m = window.__map, c = m.project([%f, %f]); m.fire('click', { point: c, lngLat: {lng: %f, lat: %f}, originalEvent: {} }); }" % (lerp(0.4)[0], lerp(0.4)[1], lerp(0.4)[0], lerp(0.4)[1]))
    a.page.wait_for_timeout(300)
    a.page.click("#feedClose"); a.page.wait_for_timeout(300); ok(not a.visible("#feed"), "camera card did not close")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def trip_report(pw):
    net = Net(); a = App(pw, net); a.route_to_sisters()
    ok(not a.visible("#startNav") if a.page.locator("#startNav").count() else True, "no driving mode button expected")
    a.page.click("#tripBtn"); a.page.wait_for_timeout(400)
    ok(a.visible("#tripRep"), "trip report did not open")
    t = a.text("#tripRep")
    for w in ["Safety warnings", "Police alerts", "Traffic cameras", "Flock", "Two vehicle crash"]:
        ok(w in t, f"trip report missing {w!r}: {t[:300]}")
    ok(a.page.evaluate("document.querySelector('#tripRep').scrollWidth <= innerWidth"), "trip report scrolls sideways")
    a.shot("trip-report")
    a.page.go_back(); a.page.wait_for_timeout(300)
    ok(not a.visible("#tripRep") and a.visible("#tripBtn"), "Back should close the trip report and keep the route")
    a.page.click("#tripBtn"); a.page.wait_for_timeout(300)
    a.page.locator("#tripRep [data-feed]").first.click(); a.page.wait_for_timeout(400)
    ok(a.visible("#feed") and not a.visible("#tripRep"), "View live should open the camera card")
    a.page.go_back(); a.page.wait_for_timeout(300)
    ok(not a.visible("#feed") and a.visible("#tripBtn"), "Back from the camera card should return to the route")
    a.page.go_back(); a.page.wait_for_timeout(300)
    ok(not a.visible("#tripBtn"), "Back on the route should clear it")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def wildfires(pw):
    net = Net(); net.fires = True; a = App(pw, net); a.page.wait_for_timeout(600)
    ok(net.count("arcgis") >= 1, "fires should load from NIFC")
    a.page.click('nav button[data-v="vAlerts"]'); a.page.wait_for_timeout(300)
    t = a.text("#alertList")
    ok("Wildfires" in t and "Test Creek" in t and "20% contained" in t, "fire missing from Alerts: " + t[:300])
    ok("Old Fire" not in t, "contained fires should be hidden")
    a.page.click('nav button[data-v="vSettings"]'); a.page.click('nav button[data-v="map"]'); a.page.wait_for_timeout(200)
    a.route_to_sisters()
    ok("OR 22" in a.text(".routes button.on"), "the route away from the fire should be recommended first: " + a.text(".routes"))
    a.page.locator(".routes button", has_text="US 20").click(); a.page.wait_for_timeout(300)
    ok("risk" in a.text(".drate").lower() and "wildfire" in a.text(".drate").lower(), "danger meter should mention the fire: " + a.text(".drate"))
    a.page.click("#tripBtn"); a.page.wait_for_timeout(400)
    t = a.text("#tripRep")
    ok("Wildfires near the route" in t and "Test Creek" in t, "fire missing from trip report: " + t[:400])
    a.shot("trip-fire")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def places_layer(pw):
    net = Net(); a = App(pw, net)
    ok(net.count("overpass") >= 1, "places should load from Overpass")
    a.page.click("#lyPoi"); a.page.wait_for_timeout(300)
    ok(a.visible("#poiPanel") and "Speed cameras" in a.text("#poiPanel"), "places panel missing")
    n = a.page.evaluate("JSON.parse(localStorage.getItem('cache:pois3')).v.length")
    ok(n == 3, f"expected 3 cached places, got {n}")
    kinds = a.page.evaluate("JSON.parse(localStorage.getItem('cache:pois3')).v.map(p => p.kind)")
    ok("flock" in kinds, f"Flock camera not recognised: {kinds}")
    ok("Flock cameras" in a.text("#poiPanel"), "Flock toggle missing")
    a.shot("places-panel"); a.close()

def brand_search(pw):
    net = Net()
    far = {"geometry": {"coordinates": [-122.9, 44.9]}, "properties": {"name": "McDonald's", "city": "Salem"}}
    near = {"geometry": {"coordinates": [-121.32, 44.06]}, "properties": {"name": "McDonald's", "city": "Bend"}}
    net.photon = {"features": [far, near]}
    a = App(pw, net)
    a.page.fill("#q", "mcdonalds"); a.page.wait_for_timeout(900)
    first = a.page.locator("#results [data-i]").first.inner_text()
    ok("Bend" in first and "mi" in first, "nearest McDonald's should come first with a distance, got: " + first)
    a.shot("brand-search"); a.close()

def nearby_category(pw):
    net = Net(); a = App(pw, net)
    a.page.click('#chips button[data-c="gas"]'); a.page.wait_for_timeout(1500)
    ok(a.page.locator(".prow").count() >= 1, "category results missing")
    ok("Test Gas" in a.text(".plist") and "mi" in a.text(".plist"), "expected a nearest-first gas row with distance")
    a.shot("nearby-gas")
    a.page.locator(".prow").first.click(); a.page.wait_for_timeout(600)
    ok(a.visible("#goRoute"), "picking a result should open Directions")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def recents_and_category_suggestion(pw):
    net = Net(); a = App(pw, net)
    a.page.click("#q"); a.page.wait_for_timeout(300)
    ok("Santiam Pass" in a.text("#results"), "saved places should list on focus")
    a.page.fill("#q", "gas"); a.page.wait_for_timeout(900)
    ok("Search nearby" in a.text("#results"), "typing 'gas' should suggest a nearby search")
    a.shot("search-suggest"); a.close()

def gas_prices(pw):
    net = Net(); a = App(pw, net)
    a.page.evaluate("localStorage.setItem('eia_key','k')")
    a.page.click('#chips button[data-c="gas"]'); a.page.wait_for_timeout(1800)
    ok("3.62" in a.text(".gavg"), "EIA average missing: " + a.text(".gavg"))
    row = a.page.locator(".prow", has_text="Far Gas")
    row.locator("[data-pr]").click(); row.locator("input").fill("3.49"); row.locator("[data-save]").click(); a.page.wait_for_timeout(300)
    ok("3.49" in a.text(".plist"), "logged price not shown")
    a.page.click("#fCheap"); a.page.wait_for_timeout(300)
    ok("Far Gas" in a.page.locator(".prow").first.inner_text(), "cheapest-first should put the logged $3.49 station first")
    a.shot("gas-prices"); ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def long_press_pin(pw):
    net = Net(); a = App(pw, net)
    a.page.mouse.click(200, 400); a.page.wait_for_timeout(300)
    ok(not a.visible("#goRoute"), "a plain tap must not drop a pin")
    a.page.mouse.move(200, 400); a.page.mouse.down(); a.page.wait_for_timeout(900); a.page.mouse.up(); a.page.wait_for_timeout(300)
    ok(a.visible("#goRoute") and "Dropped pin" in a.text("#sheet"), "holding should drop a pin")
    a.close()

def map_types(pw):
    net = Net(); a = App(pw, net)
    a.page.click("#lyPoi"); a.page.wait_for_timeout(200)
    ok(a.visible("#mapTypes"), "map type tiles missing")
    a.page.click('#mapTypes [data-t="satellite"]'); a.page.wait_for_timeout(800)
    ok(a.page.evaluate("localStorage.getItem('maptype')") == "satellite", "satellite not remembered")
    ok(net.count("nationalmap.gov") > 0, "satellite should request USGS imagery tiles")
    a.shot("satellite")
    a.page.click('#mapTypes [data-t="terrain"]'); a.page.wait_for_timeout(500)
    ok(any("USGSTopo" in h for h in net.hits), "terrain should request USGS topo tiles")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def saved_places(pw):
    net = Net(); a = App(pw, net)
    a.route_to_sisters()
    a.page.click("#clear"); a.page.wait_for_timeout(200)
    # star a place and set home from the sheet
    a.page.click("#q"); a.page.wait_for_timeout(200)
    a.page.locator("#results [data-r]", has_text="Bend").first.click(); a.page.wait_for_timeout(500)
    a.page.click("#qaSave"); a.page.click("#qaHome"); a.page.wait_for_timeout(200)
    a.page.click("#clear"); a.page.click("#q"); a.page.wait_for_timeout(200)
    ok("Home" in a.text("#results") and "Bend" in a.text("#results .slots"), "home shortcut should show Bend")
    ok(a.page.locator('#results .sechead', has_text="Saved").count() >= 1, "starred place should be listed as Saved")
    a.shot("saved")
    a.page.click('[data-slot="home"]'); a.page.wait_for_timeout(500)
    ok(a.visible("#goRoute"), "tapping Home should set it as the destination")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def add_stop(pw):
    net = Net(); a = App(pw, net)
    a.route_to_sisters()
    ok("Arrive at" in a.text("#sheet"), "route sheet should show an arrival time")
    a.page.click("#addStop"); a.page.wait_for_timeout(300)
    a.page.locator("#results [data-r]", has_text="Corvallis").first.click(); a.page.wait_for_timeout(2500)
    ok("Stop 1" in a.text("#sheet") and "Corvallis" in a.text("#sheet"), "stop should be listed in the sheet")
    last = [h for h in net.hits if "osrm" in h][-1]
    ok(last.count("%3B") + last.count(";") == 2, f"route request should have 3 points: {last}")
    a.page.click("[data-rmstop]"); a.page.wait_for_timeout(2500)
    ok("Stop 1" not in a.text("#sheet"), "stop should be removable")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def avoid_compass_places(pw):
    net = Net(); a = App(pw, net)
    a.route_to_sisters()
    a.page.click("#optBtn"); a.page.wait_for_timeout(200)
    ok(a.visible("#tripOpts"), "trip options screen should open")
    a.page.click('#tripOpts [data-k="highways"]'); a.page.click('#tripOpts [data-k="ferries"]'); a.page.click("#toClose"); a.page.wait_for_timeout(2500)
    last = [h for h in net.hits if "osrm" in h][-1]
    ok("exclude=motorway" in last and "ferry" in last, f"avoid choices should reach the router: {last}")
    ok(a.page.locator(".rlabel").count() >= 1, "route time bubbles should show on the map")
    a.page.click("#clear")
    a.page.evaluate("map && 0") if False else None
    a.page.evaluate("window.__map && window.__map.setBearing(40)")
    a.page.click("#q"); a.page.wait_for_timeout(200)
    a.page.locator("#results [data-r]", has_text="Bend").first.click(); a.page.wait_for_timeout(400)
    a.page.click("#qaSave"); a.page.click("#clear"); a.page.click("#lyPoi"); a.page.wait_for_timeout(200)
    ok("Bend" in a.text("#myPlaces"), "saved place should be listed under Your places")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def along_route_and_steps(pw):
    net = Net(); a = App(pw, net)
    a.route_to_sisters()
    a.page.click("#stepsBtn"); a.page.wait_for_timeout(200)
    ok(a.page.locator(".steps .st").count() >= 2, "steps list should show")
    a.page.click('[data-along="gas"]'); a.page.wait_for_timeout(1500)
    ok("Test Gas" in a.text(".plist") and "into your trip" in a.text(".plist"), "along-route results missing: " + a.text(".plist"))
    ov = [h for h in net.hits if "overpass" in h and "fuel" in h][-1]
    ok(ov.count("%2C") > 10, "request should use a polyline of points")
    a.shot("along-route")
    a.page.locator("[data-go]").first.click(); a.page.wait_for_timeout(2500)
    ok("Stop 1" in a.text("#sheet") and "Test Gas" in a.text("#sheet"), "result should be added as a stop")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def you_tab_and_search_screen(pw):
    net = Net(); a = App(pw, net)
    a.page.click("#q"); a.page.wait_for_timeout(400)
    ok(a.page.evaluate("document.body.classList.contains('searching')"), "search focus should open the full search screen")
    ok(a.page.locator("#results .sechead").count() >= 1, "search screen should have headings")
    a.shot("search-screen")
    a.page.locator("#results [data-r]", has_text="Bend").first.click(); a.page.wait_for_timeout(500)
    a.page.click("#qaSave"); a.page.click('nav [data-v="vYou"]'); a.page.wait_for_timeout(300)
    ok("Bend" in a.text("#youSaves") and "Bend" in a.text("#youRecent"), "You tab should list the saved and recent place")
    a.shot("you")
    a.page.locator("#youSaves .yr").first.click(); a.page.wait_for_timeout(600)
    ok(a.visible("#goRoute"), "tapping a saved place should open it on the map")
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def routing_fallback(pw):
    net = Net(); net.osrm_status = 403; a = App(pw, net)
    a.route_to_sisters()
    ok(net.count("FALLBACK") >= 1, "a 403 from the main routing server should fall back to the second one")
    ok(a.visible("#tripBtn"), "route should still be shown after falling back: " + a.text("#sheet"))
    ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def alerts_layout(pw):
    net = Net(); a = App(pw, net)
    a.page.click('nav [data-v="vAlerts"]'); a.page.wait_for_timeout(800)
    w = a.page.evaluate("[document.querySelector('#vAlerts').scrollWidth, document.querySelector('#vAlerts').clientWidth]")
    ok(w[0] <= w[1] + 1, f"Alerts must not scroll sideways: {w}")
    ok(a.page.evaluate("document.querySelector('#vAlerts').scrollLeft") == 0, "Alerts view should not be shifted")
    a.shot("alerts-layout"); ok(not a.errors, f"JS errors: {a.errors}"); a.close()

def dark_mode(pw):
    net = Net(); a = App(pw, net, dark=True); a.route_to_sisters(); a.shot("routes-dark"); a.close()

SCENARIOS = [boot, settings_links, tripcheck_error, search, route_choices, camera_feed, trip_report, wildfires, places_layer, brand_search, nearby_category, recents_and_category_suggestion, gas_prices, long_press_pin, map_types, saved_places, add_stop, avoid_compass_places, along_route_and_steps, you_tab_and_search_screen, routing_fallback, alerts_layout, dark_mode]

if __name__ == "__main__":
    only = sys.argv[1:]
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "-d", WWW], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL); time.sleep(1)
    failed = 0
    try:
        with sync_playwright() as pw:
            for fn in SCENARIOS:
                if only and fn.__name__ not in only: continue
                try: fn(pw); print("PASS", fn.__name__)
                except Exception as e: failed += 1; print("FAIL", fn.__name__, "-", e); traceback.print_exc(limit=2)
    finally: srv.kill()
    sys.exit(1 if failed else 0)
