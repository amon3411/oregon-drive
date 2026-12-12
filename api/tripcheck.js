// Vercel serverless proxy for the ODOT TripCheck API.
// Keeps the API key on the server and adds CORS headers so the app can call it from a browser.
// Set TRIPCHECK_KEY in the Vercel project's environment variables.

const ALLOWED = /^(Incidents|Incidents\/Metadata|Cctv\/Inventory|Dms\/Inventory|Dms\/Status|Rwis\/Inventory|Rwis\/Status|v2\/Rwis\/Inventory|v2\/Rwis\/Status|RW\/Reports|RW\/Metadata)(\?[A-Za-z0-9=&,.\-%]*)?$/i;

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const path = String(req.query.path || "Incidents");
  if (!ALLOWED.test(path)) return res.status(400).json({ error: "path not allowed" });
  if (!process.env.TRIPCHECK_KEY) return res.status(500).json({ error: "TRIPCHECK_KEY not set" });
  try {
    const r = await fetch("https://api.odot.state.or.us/tripcheck/" + path, {
      headers: { "Ocp-Apim-Subscription-Key": process.env.TRIPCHECK_KEY, "Cache-Control": "no-cache" }
    });
    const body = await r.text();
    res.setHeader("Cache-Control", "s-maxage=60");
    res.setHeader("Content-Type", r.headers.get("content-type") || "application/json");
    res.status(r.status).send(body);
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
};
