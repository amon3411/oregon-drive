// Tiny static server for testing in a desktop browser: npm run dev -> http://localhost:8080
const http = require("http"), fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..", "www");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };
http.createServer((req, res) => {
  let p = path.normalize(decodeURIComponent(req.url.split("?")[0])).replace(/^(\.\.[\/\\])+/, "");
  if (p.endsWith("/") || p === "") p = path.join(p, "index.html");
  const file = path.join(root, p);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
}).listen(8080, () => console.log("http://localhost:8080"));
