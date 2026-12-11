import test from "node:test";
import assert from "node:assert/strict";
import { normalizeIncidents } from "../www/js/tripcheck.js";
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
