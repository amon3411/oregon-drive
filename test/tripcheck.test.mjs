import test from "node:test";
import assert from "node:assert/strict";
import { normalizeIncidents, normalizeCameras } from "../www/js/tripcheck.js";
import { inRegion, haversine } from "../www/js/util.js";

test("reads nested lat/lon and text fields", () => {
  const out = normalizeIncidents({ incidents: [{ "incident-id": "A1", headline: "Crash on US-20", location: { "start-latitude": 44.4, "start-longitude": -121.9 }, comments: "Right lane blocked" }] });
  assert.equal(out.length, 1);
  assert.equal(out[0].title, "Crash on US-20");
  assert.equal(out[0].detail, "Right lane blocked");
});
test("marks closures and accepts string coordinates", () => {
  const out = normalizeIncidents([{ id: "B", lat: "44.0", lon: "-121.3", "event-type-name": "Road Closure" }]);
  assert.equal(out[0].kind, "closure");
});
test("skips records without coordinates", () => {
  assert.equal(normalizeIncidents({ incidents: [{ id: "C", headline: "no coords" }] }).length, 0);
});
test("region covers Bend, Santiam Pass and Newport but not Portland-east or Boise", () => {
  assert.ok(inRegion(-121.3153, 44.0582));
  assert.ok(inRegion(-121.8667, 44.4254));
  assert.ok(inRegion(-124.0535, 44.6368));
  assert.ok(!inRegion(-116.2, 43.6));
});
test("haversine Bend to Newport is roughly 190 km straight line", () => {
  const d = haversine([-121.3153, 44.0582], [-124.0535, 44.6368]) / 1000;
  assert.ok(d > 180 && d < 230, String(d));
});

test("reads ODOT camera inventory records", () => {
  const raw = { CctvInventory: { "organization-information": { "organization-name": "ODOT" }, CCTVInventoryRequest: [
    { "device-id": 101, "device-name": "US20 at Santiam Pass", latitude: 44.4254, longitude: -121.8667, "route-id": "US20", milepoint: 82.1, "cctv-url": "http://tripcheck.com/RoadCams/cams/Santiam_Pass.jpg" },
    { "device-id": 102, "device-name": "No coords" } ] } };
  const cams = normalizeCameras(raw);
  assert.equal(cams.length, 1);
  assert.equal(cams[0].name, "US20 at Santiam Pass");
  assert.equal(cams[0].url, "https://tripcheck.com/RoadCams/cams/Santiam_Pass.jpg");
});
test("camera list as a plain array", () => {
  assert.equal(normalizeCameras([{ "device-id": 1, latitude: "44.0", longitude: "-121.3", "cctv-url": "https://example.com/a.jpg" }]).length, 1);
});

import { classify } from "../www/js/tripcheck.js";
test("classify sorts incident text into categories", () => {
  assert.equal(classify("two vehicle crash blocking lane"), "crash");
  assert.equal(classify("road closed due to snow"), "closure");
  assert.equal(classify("oregon state police on scene"), "police");
  assert.equal(classify("chains required"), "weather");
  assert.equal(classify("paving operations"), "work");
  assert.equal(classify("something else"), "incident");
});

import { normalizeRwis, normalizeDms, normalizeReports, describeRwis } from "../www/js/roadwx.js";
import { normalizeIncidentsV1 } from "../www/js/tripcheck.js";

test("incidents parse the documented response shape", () => {
  const raw = { incidents: [{ "incident-id": "I1", "event-type-id": "VH", headline: "Crash on US 20", comments: "Right lane blocked",
    location: { "location-name": "US 20 near Sisters", "route-id": "US20", "start-location": { "start-lat": 44.29, "start-long": -121.55 } } }] };
  const [x] = normalizeIncidentsV1(raw, { VH: "Vehicle crash" });
  assert.equal(x.kind, "crash"); assert.equal(x.lat, 44.29); assert.match(x.detail, /Sisters/);
});
test("RWIS v2 converts tenths of degrees C and skips error values", () => {
  const inv = { "ess-site-list": [{ "station-id": 7, "station-name": "Santiam Pass", latitude: 44.42, longitude: -121.86, "route-id": "US20" }] };
  const stat = { WeatherStations: [{ "station-id": "7", RoadWeather: { "air-temperature": -30, "avg-wind-speed": 100, visibility: 1000001 },
    SurfaceCondition: { "surface-temperatures": [{ "sensor-id": 1, "surface-temperature": -5 }, { "sensor-id": 2, "surface-temperature": 1001 }] } }] };
  const [s] = normalizeRwis(inv, stat);
  assert.equal(s.air, 27); assert.equal(s.surface, 31); assert.equal(s.icy, true);
  assert.equal(s.windMph, 22); assert.equal(s.visMi, null);
  assert.match(describeRwis(s), /road 31°F/);
});
test("DMS joins message lines", () => {
  const inv = { "dms-inventory-items": [{ "device-id": 3, "device-name": "US20 MP 80", latitude: 44.3, longitude: -121.6 }] };
  const stat = { dmsItems: [{ "device-id": 3, dmsCurrentMessage: { phase1Line1: "CHAINS REQUIRED", phase1Line2: "SANTIAM PASS", phase2Line1: "" } }] };
  assert.equal(normalizeDms(inv, stat)[0].msg, "CHAINS REQUIRED / SANTIAM PASS");
});
test("road reports resolve ids through metadata and flag chain rules", () => {
  const meta = { "road-weather-items": { "road-condition-list": [{ "road-cond-id": 4, "road-cond-desc": "Packed snow" }],
    "driving-restriction-list": [{ "restriction-id": "T2", "restriction-desc": "Carry chains or traction tires" }] } };
  const raw = { "road-weather-reports": [{ "station-id": 9, location: { "location-name": "Santiam Pass", "start-location": { "start-lat": 44.42, "start-long": -121.86 } },
    "road-conditions": { "road-cond-id": 4 }, "driving-restriction": { "restriction-id": "T2" } }] };
  const [r] = normalizeReports(raw, meta);
  assert.equal(r.road, "Packed snow"); assert.equal(r.chains, true);
});

import { rankRoutes } from "../www/js/routing.js";
const line = (lat0, lon0, lat1, lon1, n = 21) => ({ type: "LineString", coordinates: Array.from({ length: n }, (_, i) => [lon0 + (lon1 - lon0) * i / (n - 1), lat0 + (lat1 - lat0) * i / (n - 1)]) });
test("smart ranking avoids a closed road and explains with a score", () => {
  const quick = { duration: 3600, distance: 90000, geometry: line(44.0, -121.3, 44.4, -121.9) };     // shorter but closed
  const slow = { duration: 4500, distance: 110000, geometry: line(44.0, -121.3, 44.0, -122.5).coordinates ? line(44.0, -121.3, 43.6, -122.5) : null };
  const ctx = { incidents: [{ lat: 44.2, lon: -121.6, kind: "closure" }], rwis: [], reports: [], dms: [] };
  const [best, second] = rankRoutes([quick, slow], ctx);
  assert.equal(best.route, slow); assert.equal(best.fastest, false);
  assert.equal(second.route, quick); assert.equal(second.fastest, true); assert.equal(second.closure, true);
});
test("small delays do not beat a much slower detour", () => {
  const a = { duration: 3600, distance: 90000, geometry: line(44.0, -121.3, 44.4, -121.9) };
  const b = { duration: 5400, distance: 120000, geometry: line(44.0, -121.3, 43.6, -122.5) };
  const ctx = { incidents: [{ lat: 44.2, lon: -121.6, kind: "crash" }], rwis: [], reports: [], dms: [] };
  assert.equal(rankRoutes([a, b], ctx)[0].route, a);       // 1 crash is about 8 min, the detour costs 30
});

import { parsePhoton } from "../www/js/search.js";
import { parseMaxspeed, pickLimit } from "../www/js/speedlimit.js";
test("Photon results become named places", () => {
  const r = parsePhoton({ features: [{ geometry: { coordinates: [-121.31, 44.06] }, properties: { name: "Bend", state: "Oregon" } },
    { geometry: { coordinates: [-121.3, 44.05] }, properties: { name: "Pilot Butte", street: "NE Butte Dr", city: "Bend", state: "Oregon" } }, { properties: {} }] });
  assert.equal(r.length, 2); assert.equal(r[0].name, "Bend, Oregon"); assert.deepEqual(r[1].lngLat, [-121.3, 44.05]);
});
test("speed limits parse mph and km/h", () => {
  assert.equal(parseMaxspeed("45 mph"), 45); assert.equal(parseMaxspeed("50"), 50);
  assert.equal(parseMaxspeed("100 km/h"), 62); assert.equal(parseMaxspeed("none"), null);
});
test("pickLimit prefers the road you are on, else the biggest road", () => {
  const els = [{ tags: { highway: "residential", maxspeed: "25 mph", name: "Side St" } }, { tags: { highway: "primary", maxspeed: "55 mph", name: "US 20" } }];
  assert.equal(pickLimit(els, "Side St"), 25); assert.equal(pickLimit(els, ""), 55); assert.equal(pickLimit([], ""), null);
});

import { snapToRoute } from "../www/js/routing.js";
test("snapToRoute puts a nearby fix on the line and measures distance driven", () => {
  const coords = []; for (let i = 0; i <= 20; i++) coords.push([-121 + i * 0.005, 44]);
  const route = { geometry: { coordinates: coords }, distance: 8000 };
  const s = snapToRoute(route, [-120.95, 44.0004], 0);
  assert.ok(s.dist < 60);
  assert.ok(Math.abs(s.point[1] - 44) < 1e-9);
  assert.ok(s.along > 3500 && s.along < 4500, "about halfway: " + s.along);
  assert.ok(Math.abs(s.bearing - 90) < 1);
});

import { hazardsAhead, incidentsNearRoute } from "../www/js/routing.js";
test("hazards are found on long straight segments with sparse vertices", () => {
  const route = { geometry: { coordinates: [[-121, 44], [-120.9, 44], [-120.8, 44]] }, distance: 17000 };
  const inc = [{ id: "a", lon: -120.95, lat: 44.0005, kind: "crash" }, { id: "b", lon: -121.05, lat: 44, kind: "crash" }];
  assert.equal(incidentsNearRoute(route, inc, 300).length, 1);
  const h = hazardsAhead(route, [-120.99, 44], inc, 12000, 300);
  assert.equal(h.length, 1); assert.equal(h[0].inc.id, "a");   // the one behind the car is ignored
});

import { classifyPoi, parsePois, query } from "../www/js/poi.js";
import { categoryTag } from "../www/js/search.js";
test("OSM elements become cameras and places", () => {
  assert.equal(classifyPoi({ type: "node", id: 1, lon: -121.3, lat: 44.05, tags: { man_made: "surveillance", "surveillance:type": "ALPR", manufacturer: "Flock Safety" } }).kind, "flock");
  assert.equal(classifyPoi({ type: "node", id: 2, lon: -121.3, lat: 44.05, tags: { highway: "speed_camera", maxspeed: "35" } }).name, "Speed camera (35)");
  const f = classifyPoi({ type: "way", id: 3, center: { lon: -121.31, lat: 44.06 }, tags: { amenity: "fuel", brand: "Shell" } });
  assert.deepEqual([f.kind, f.name, f.id], ["fuel", "Shell", "w3"]);
  assert.equal(classifyPoi({ type: "node", id: 4, lon: 1, lat: 1, tags: { shop: "bakery" } }), null);
  assert.equal(parsePois({ elements: [{ type: "node", id: 5, lon: -121, lat: 44, tags: { railway: "level_crossing" } }] })[0].kind, "xing");
  assert.match(query("1,2,3,4"), /ALPR[\s\S]*fuel[\s\S]*level_crossing/);
});
test("category words map to OSM tags, brands do not", () => {
  assert.equal(categoryTag("Gas"), "amenity:fuel");
  assert.equal(categoryTag("coffee shop"), "amenity:cafe");
  assert.equal(categoryTag("McDonald's"), "");
  assert.equal(categoryTag("Safeway"), "");
});

import { parseNearby, nearbyQuery, CATEGORIES } from "../www/js/poi.js";
test("nearby results carry distance, address and 24-hour flag", () => {
  const r = parseNearby({ type: "node", id: 7, lon: -121.31, lat: 44.06, tags: { name: "Shell", "addr:housenumber": "10", "addr:street": "Main St", "addr:city": "Bend", opening_hours: "24/7" } }, [-121.3, 44.05]);
  assert.equal(r.name, "Shell"); assert.equal(r.addr, "10 Main St, Bend"); assert.equal(r.open24, true); assert.ok(r.dist > 500 && r.dist < 2000);
  assert.equal(parseNearby({ type: "node", id: 8, lon: 1, lat: 1, tags: {} }, [0, 0]), null);   // unnamed: skipped
  assert.match(nearbyQuery(CATEGORIES.find(c => c.id === "gas"), [-121.3, 44.05], 12000), /around:12000,44.05,-121.3/);
});

import { REGION } from "../www/js/config.js";
test("service area covers Bend, Eugene, Corvallis and Newport", () => {
  for (const [n, lon, lat] of [["Bend", -121.3153, 44.0582], ["Eugene", -123.0868, 44.0521], ["Springfield", -123.0220, 44.0462], ["Corvallis", -123.262, 44.5646], ["Newport", -124.0535, 44.6368]])
    assert.ok(inRegion(lon, lat), n + " should be inside " + REGION.name);
});

import { parseEia, ageText } from "../www/js/gas.js";
test("EIA rows: prefers West Coast except California, drops empty values", () => {
  const rows = [
    { period: "2026-12-07", "area-name": "U.S.", value: "3.10" },
    { period: "2026-12-07", "area-name": "West Coast (PADD 5)", value: "4.05" },
    { period: "2026-12-07", "area-name": "West Coast (PADD 5) Except California", value: "3.62" },
    { period: "2026-12-07", "area-name": "Empty", value: null }];
  const r = parseEia({ response: { data: rows } });
  assert.equal(r.price, 3.62); assert.equal(r.period, "2026-12-07"); assert.match(r.area, /Except California/);
  assert.equal(parseEia({ response: { data: [{ "area-name": "U.S.", value: "3" }] } }), null);
});
test("price age text", () => {
  const now = 10 * 86400000;
  assert.equal(ageText(now - 30 * 60000, now), "just now"); assert.equal(ageText(now - 5 * 3600000, now), "5 h ago");
  assert.equal(ageText(now - 86400000, now), "yesterday"); assert.equal(ageText(now - 3 * 86400000, now), "3 days ago");
});

import { overpassFailed } from "../www/js/poi.js";
test("Overpass overload replies are recognised as failures, real empties are not", () => {
  assert.equal(overpassFailed({ elements: [], remark: 'runtime error: Query timed out in "query" at line 1' }), true);
  assert.equal(overpassFailed({ elements: [] }), false);
  assert.equal(overpassFailed({ elements: [{ id: 1 }], remark: "runtime error: out of memory" }), false);   // partial results still usable
});

import { describeReport } from "../www/js/roadwx.js";
test("report text drops stray markup", () => {
  const t = describeReport({ road: "Packed snow", wx: "Snow", rules: ["Chains Required. Vehicles towing must use chains. <No Snow Zone>"], snowIn: 0 });
  assert.ok(!/[<>]/.test(t), t);
});

import { mergeLegs } from "../www/js/routing.js";
test("trip with a stop merges into one leg and keeps the stop", () => {
  const st = (type, d) => ({ maneuver: { type }, distance: d, name: "" });
  const r = mergeLegs({ distance: 30, duration: 60, legs: [{ steps: [st("depart", 10), st("arrive", 0)] }, { steps: [st("depart", 0), st("turn", 20), st("arrive", 0)] }] });
  assert.equal(r.legs.length, 1);
  assert.deepEqual(r.legs[0].steps.map(s => s.maneuver.type), ["depart", "waypoint", "turn", "arrive"]);
  assert.equal(r.legs[0].steps[1].stop, 1);
});

import { excludeParam } from "../www/js/routing.js";
test("avoid options build the OSRM exclude parameter", () => {
  assert.equal(excludeParam(null), "");
  assert.equal(excludeParam({ highways: true }), "&exclude=motorway");
  assert.equal(excludeParam({ highways: true, tolls: true }), "&exclude=motorway,toll");
  assert.equal(excludeParam({ ferries: true }), "&exclude=ferry");
});

import { simplifyLine, alongDistance } from "../www/js/poi.js";
test("route simplification and along-route distance", () => {
  const line = Array.from({ length: 100 }, (_, i) => [-121 + i * 0.001, 44]);
  const s = simplifyLine(line, 10);
  assert.equal(s.length, 10); assert.deepEqual(s[0], line[0]); assert.deepEqual(s[9], line[99]);
  assert.ok(alongDistance(s, line[99]) > alongDistance(s, line[10]));
});

import { sentence, signLines, reportFacts } from "../www/js/roadwx.js";
test("sign and report text becomes readable", () => {
  assert.equal(sentence("CHAINS REQUIRED ON US 20"), "Chains required on US-20");
  assert.deepEqual(signLines({ phases: ["SNOW ZONE CHAINS REQUIRED", "TRACTION TIRES ALLOWED UNDER 10000 GVW"] }), ["Snow zone chains required", "Traction tires allowed under 10000 GVW"]);
  const f = reportFacts({ road: "Packed snow", wx: "Snow flurries", snowIn: 18, rules: ["Chains Required. Vehicles towing must use chains.", "<No Snow Zone>"] });
  assert.deepEqual(f.map(x => x[0]), ["Road", "Weather", "Rules"]);
  assert.ok(f.every(x => !/[<>]/.test(x[1])));
});

import { dangerRating } from "../www/js/routing.js";
test("danger rating: clear route is low, closure is severe, reasons ordered", () => {
  const none = { closure: false, crash: 0, work: 0, wx: 0, icy: 0, chains: false, other: 0 };
  assert.equal(dangerRating(none).level, "low");
  assert.equal(dangerRating(none).score, 0);
  assert.deepEqual(dangerRating(none).reasons, []);
  assert.equal(dangerRating({ ...none, closure: true }).level, "severe");
  const mid = dangerRating({ ...none, chains: true, icy: 2, work: 1 });
  assert.equal(mid.level, "high");
  assert.equal(mid.reasons[0], "Chain or traction rules");
  assert.equal(dangerRating({ ...none, work: 2 }).level, "low");
  assert.equal(dangerRating({ closure: true, crash: 9, work: 9, wx: 9, icy: 9, chains: true, other: 9 }).score, 100);
});

test("Flock and other plate readers are told apart, with details", () => {
  const f = classifyPoi({ type: "node", id: 1, lon: -121.3, lat: 44.0, tags: { man_made: "surveillance", "surveillance:type": "ALPR", manufacturer: "Flock Safety", operator: "Bend PD", "camera:direction": "90" } });
  assert.equal(f.kind, "flock"); assert.equal(f.owner, "Bend PD"); assert.equal(f.dir, "90"); assert.equal(f.maker, "Flock Safety");
  assert.equal(classifyPoi({ type: "node", id: 2, lon: -121.3, lat: 44.0, tags: { "surveillance:type": "ALPR", manufacturer: "Vigilant" } }).kind, "alpr");
  const sp = classifyPoi({ type: "node", id: 3, lon: -121.3, lat: 44.0, tags: { highway: "speed_camera", maxspeed: "35" } });
  assert.equal(sp.kind, "speed"); assert.equal(sp.maxspeed, "35");
});

import { normalizeFires, fireRadius } from "../www/js/fire.js";
test("wildfires: contained fires dropped, prescribed burns marked, names tidied", () => {
  const f = (n, cat, size, pct, c = [-121.5, 44.2]) => ({ type: "Feature", geometry: { type: "Point", coordinates: c }, properties: { IncidentName: n, IncidentTypeCategory: cat, IncidentSize: size, PercentContained: pct } });
  const out = normalizeFires({ features: [f("BIG CREEK", "WF", 1200, 30), f("DONE", "WF", 10, 100), f("SODA RX", "RX", 77, null), f("ODD", "CX", 5, 0), { type: "Feature", geometry: null, properties: {} }] });
  assert.equal(out.length, 2);
  assert.equal(out[0].name, "Big Creek"); assert.equal(out[0].kind, "wf"); assert.equal(out[0].contained, 30);
  assert.equal(out[1].kind, "rx"); assert.equal(out[1].name, "Soda RX");
  assert.ok(fireRadius({ acres: 1000 }) > 1000 && fireRadius({ acres: null }) === 0);
});
test("danger rating counts wildfires near the route", () => {
  const none = { fire: 0, closure: false, crash: 0, work: 0, wx: 0, icy: 0, chains: false, other: 0 };
  assert.equal(dangerRating({ ...none, fire: 1 }).level, "moderate");
  assert.equal(dangerRating({ ...none, fire: 2 }).level, "high");
  assert.match(dangerRating({ ...none, fire: 1 }).reasons[0], /wildfire/);
});
