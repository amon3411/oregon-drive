import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { parseApiFile } from "../www/js/apidef.js";

const json = JSON.stringify({ info: { title: "T", version: "1" }, servers: [{ url: "http://x.test/a" }, { url: "https://x.test/a/" }],
  components: { securitySchemes: { k: { type: "apiKey", name: "X-Key", in: "header" }, q: { type: "apiKey", name: "key", in: "query" } } },
  paths: { "/Incidents": {}, "/v2/Rwis/Status": {} } });
const yaml = `openapi: 3.0.1
info:
  title: T
  version: '1'
servers:
- url: http://x.test/a
- url: https://x.test/a/
paths:
  /Incidents:
    get:
      summary: x
  /v2/Rwis/Status:
    get:
      summary: y
components:
  securitySchemes:
    q:
      type: apiKey
      name: key
      in: query
    k:
      type: apiKey
      name: X-Key
      in: header
`;
for (const [n, src] of [["json", json], ["yaml", yaml]]) {
  test(`parseApiFile reads ${n}`, () => {
    const d = parseApiFile(src);
    assert.equal(d.base, "https://x.test/a"); assert.equal(d.keyHeader, "X-Key");
    assert.deepEqual(d.paths, ["/Incidents", "/v2/Rwis/Status"]);
  });
}
test("real TripCheck YAML export parses the same as the JSON", { skip: !existsSync("/tmp/tc.yaml") }, () => {
  const j = parseApiFile(readFileSync("/mnt/user-data/uploads/1bb577ab-tripcheck-api-v1-0.json", "utf8")), y = parseApiFile(readFileSync("/tmp/tc.yaml", "utf8"));
  assert.equal(y.base, j.base); assert.equal(y.keyHeader, "Ocp-Apim-Subscription-Key"); assert.equal(y.paths.length, j.paths.length);
});
test("rejects non-API files", () => assert.throws(() => parseApiFile("hello: world")));

import { findKey } from "../www/js/apidef.js";
test("findKey pulls a real key if a file carries one, and ignores header names", () => {
  assert.equal(findKey('{"headers":{"Ocp-Apim-Subscription-Key":"0123456789abcdef0123456789abcdef"}}'), "0123456789abcdef0123456789abcdef");
  assert.equal(findKey("https://x/y?subscription-key=ABCDEF0123456789ABCDEF0123456789"), "ABCDEF0123456789ABCDEF0123456789");
  assert.equal(findKey('{"name":"Ocp-Apim-Subscription-Key","in":"header"}'), "");
});
