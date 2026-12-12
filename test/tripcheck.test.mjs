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

import { normalizeRwis, normalizeDms, describeRwis } from "../www/js/roadwx.js";
test("RWIS inventory and status merge by station id", () => {
  const inv = { RwisInventory: [{ "station-id": "7", "station-name": "Santiam Pass", latitude: 44.42, longitude: -121.86 }] };
  const stat = { RwisStatus: [{ "station-id": "7", "air-temperature": 28, "surface-temperature": 31, "surface-condition": "Ice Warning", "wind-speed": 14 }] };
  const [s] = normalizeRwis(inv, stat);
  assert.equal(s.name, "Santiam Pass");
  assert.equal(s.surface, 31); assert.equal(s.icy, true);
  assert.match(describeRwis(s), /road 31°F/);
});
test("DMS message text is joined from status lines", () => {
  const inv = [{ "device-id": "3", "device-name": "US20 MP 80", latitude: 44.3, longitude: -121.6 }];
  const stat = [{ "device-id": "3", "message-line1": "CHAINS REQUIRED", "message-line2": "SANTIAM PASS" }];
  const [d] = normalizeDms(inv, stat);
  assert.equal(d.msg, "CHAINS REQUIRED / SANTIAM PASS");
});
