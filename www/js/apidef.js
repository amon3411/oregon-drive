import { store } from "./store.js";

// Read an OpenAPI file (JSON or YAML) and keep just what the app needs: the server address, the name of
// the key header, and the list of endpoint paths. Field parsing stays in the app's code.
const KEY = "api_def";

function fromJson(o) {
  const urls = (o.servers || []).map(s => s.url).filter(Boolean);
  const schemes = (o.components && o.components.securitySchemes) || o.securityDefinitions || {};
  const hdr = Object.values(schemes).find(s => s.type === "apiKey" && s.in === "header");
  return { title: (o.info && o.info.title) || "API", version: (o.info && o.info.version) || "", urls, keyHeader: hdr && hdr.name, paths: Object.keys(o.paths || {}) };
}

// Line-based reader for the three things above. Works on normal OpenAPI YAML layout; not a general YAML parser.
function fromYaml(text) {
  const lines = text.replace(/\r/g, "").split("\n"), unq = s => s.trim().replace(/^["']|["']$/g, "");
  const out = { title: "API", version: "", urls: [], keyHeader: undefined, paths: [] };
  let section = "", inInfo = false, scheme = null;
  for (const ln of lines) {
    if (/^[^\s-]/.test(ln)) { section = ln.replace(/:.*/, "").trim(); inInfo = section === "info"; scheme = null; continue; }
    if (section === "info") { let m; if ((m = ln.match(/^\s+title:\s*(.+)$/))) out.title = unq(m[1]); if ((m = ln.match(/^\s+version:\s*(.+)$/))) out.version = unq(m[1]); }
    else if (section === "servers") { const m = ln.match(/url:\s*(\S+)/); if (m) out.urls.push(unq(m[1])); }
    else if (section === "paths") { const m = ln.match(/^ {1,4}["']?(\/[^"':]*)["']?:\s*$/); if (m) out.paths.push(m[1]); }
    else if (section === "components" || section === "securityDefinitions") {
      if (/^\s+type:\s*apiKey/.test(ln)) scheme = { header: false, name: "" };
      if (scheme) {
        let m;
        if ((m = ln.match(/^\s+in:\s*(\S+)/))) scheme.header = unq(m[1]) === "header";
        if ((m = ln.match(/^\s+name:\s*(\S+)/))) scheme.name = unq(m[1]);
        if (scheme.header && scheme.name && !out.keyHeader) out.keyHeader = scheme.name;
      }
    }
  }
  return out;
}

// A real key, if the file happens to carry one: "Ocp-Apim-Subscription-Key: <key>", "subscription-key=<key>", or a bare 32-character hex string.
// (Plain OpenAPI exports only name the header and hold no key.)
export function findKey(text) {
  const m = text.match(/subscription-key["']?\s*[:=]\s*["']?([0-9a-f]{32})/i) || text.match(/\b([0-9a-f]{32})\b/i);
  return m ? m[1] : "";
}
export function parseApiFile(text) {
  const t = text.trim();
  const d = t.startsWith("{") ? fromJson(JSON.parse(t)) : fromYaml(t);
  if (!d.paths.length) throw new Error("No endpoints found. Is this an OpenAPI file?");
  const https = d.urls.find(u => /^https:/i.test(u));
  d.base = (https || d.urls[0] || "").replace(/\/+$/, "");
  d.key = findKey(t);
  return d;
}

export const saveApiDef = d => store.set(KEY, JSON.stringify({ title: d.title, version: d.version, base: d.base, keyHeader: d.keyHeader, paths: d.paths }));
export const clearApiDef = () => store.set(KEY, "");
export function getApiDef() { try { return JSON.parse(store.get(KEY) || "null"); } catch (e) { return null; } }

// Is this endpoint listed in the imported file? (No file imported: everything is allowed.)
export function supports(path) {
  const d = getApiDef(); if (!d) return true;
  const p = "/" + path.split("?")[0].replace(/^\//, "");
  return d.paths.some(x => x.toLowerCase() === p.toLowerCase());
}
