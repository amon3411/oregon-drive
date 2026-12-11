// GPS wrapper: uses the native Capacitor Geolocation plugin in the Android app, and the browser API elsewhere.
let started = false;

export function watchLocation(onFix, onError) {
  if (started) return;
  started = true;
  const G = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Geolocation;
  if (G && G.watchPosition) {
    const start = () => G.watchPosition({ enableHighAccuracy: true }, (pos, err) => {
      if (err || !pos) { onError && onError(err); return; }
      onFix([pos.coords.longitude, pos.coords.latitude], pos.coords);
    });
    (G.requestPermissions ? G.requestPermissions().catch(() => {}) : Promise.resolve()).then(start);
    return;
  }
  if (!navigator.geolocation) { onError && onError(new Error("No geolocation")); return; }
  navigator.geolocation.watchPosition(
    p => onFix([p.coords.longitude, p.coords.latitude], p.coords),
    e => onError && onError(e),
    { enableHighAccuracy: true }
  );
}

// Keep the screen on while navigating (ignored where unsupported).
let lock = null;
export async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock) lock = await navigator.wakeLock.request("screen");
    else if (lock) { await lock.release(); lock = null; }
  } catch (e) { /* ignore */ }
}
