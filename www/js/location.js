// GPS wrapper: uses the native Capacitor Geolocation plugin in the Android app, and the browser API elsewhere.
let started = false;

// Start location. Order: ask permission, take a quick coarse (network) fix so the dot appears right away even
// indoors, then follow with high-accuracy GPS. onError(kind) gets "denied" or "unavailable".
export function watchLocation(onFix, onError) {
  if (started) return;
  started = true;
  const fix = (p) => p && p.coords && onFix([p.coords.longitude, p.coords.latitude], p.coords);
  const G = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Geolocation;
  if (G && G.watchPosition) {
    (async () => {
      try {
        const perm = G.requestPermissions ? await G.requestPermissions() : null;
        if (perm && perm.location === "denied" && perm.coarseLocation === "denied") { started = false; onError && onError("denied"); return; }
      } catch (e) { /* carry on: the calls below report their own errors */ }
      G.getCurrentPosition({ enableHighAccuracy: false, timeout: 8000, maximumAge: 120000 }).then(fix).catch(() => {});
      G.watchPosition({ enableHighAccuracy: true, timeout: 30000, maximumAge: 5000 }, (pos, err) => {
        if (err || !pos) { if (err && /denied|permission/i.test(String(err.message || err))) { started = false; onError && onError("denied"); } return; }
        fix(pos);
      });
    })();
    return;
  }
  if (!navigator.geolocation) { started = false; onError && onError("unavailable"); return; }
  navigator.geolocation.getCurrentPosition(fix, () => {}, { enableHighAccuracy: false, timeout: 8000, maximumAge: 120000 });
  navigator.geolocation.watchPosition(fix, e => { if (e && e.code === 1) { started = false; onError && onError("denied"); } }, { enableHighAccuracy: true });
}

// Keep the screen on while navigating (ignored where unsupported).
let lock = null;
export async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock) lock = await navigator.wakeLock.request("screen");
    else if (lock) { await lock.release(); lock = null; }
  } catch (e) { /* ignore */ }
}
