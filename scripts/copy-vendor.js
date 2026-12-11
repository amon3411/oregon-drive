// Copies MapLibre from node_modules into www/vendor so the app (and APK) ships it, no CDN needed.
const fs = require("fs"), path = require("path");
const from = path.join(__dirname, "..", "node_modules", "maplibre-gl", "dist");
const to = path.join(__dirname, "..", "www", "vendor");
fs.mkdirSync(to, { recursive: true });
for (const f of ["maplibre-gl.js", "maplibre-gl.css"]) fs.copyFileSync(path.join(from, f), path.join(to, f));
console.log("vendor files copied to www/vendor");
