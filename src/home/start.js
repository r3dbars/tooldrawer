// The directory and installation links work even if animation code cannot load.
import { startMetrics } from "../ui/metrics.js";
try { startMetrics("home"); } catch { /* Reporting must never block navigation. */ }

const root = document.documentElement;
function fallback() {
  root.classList.remove("intro", "lock", "js");
}
const tour = document.getElementById("tour").dataset.module;
const load = () => import(tour).catch(fallback);
// Give the static links and headline the first paint. Avoid the 3D download
// on metered connections until someone starts exploring the page.
if (navigator.connection?.saveData && !location.hash) {
  const events = ["pointerdown", "keydown", "scroll"];
  function activate() {
    for (const name of events) removeEventListener(name, activate);
    load();
  }
  for (const name of events) addEventListener(name, activate, { passive: true });
} else {
  (window.requestIdleCallback || (fn => setTimeout(fn, 0)))(load, { timeout: 350 });
}
