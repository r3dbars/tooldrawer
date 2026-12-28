// The directory and installation links work even if animation code cannot load.
import { startMetrics } from "../ui/metrics.js";
try { startMetrics("home"); } catch { /* Reporting must never block navigation. */ }

const tour = document.getElementById("tour");
function load() {
  import(tour.dataset.selected || tour.dataset.module)
    .catch(() => document.documentElement.classList.remove("intro", "lock", "js"))
    .finally(() => tour.input?.abort());
}
if (navigator.connection?.saveData && !location.hash && tour.input && !tour.input.signal.aborted) {
  tour.input.signal.addEventListener("abort", load, { once: true });
} else if (tour.dataset.selected === tour.dataset.plain) load();
else (window.requestIdleCallback || (fn => setTimeout(fn, 0)))(load, { timeout: 350 });
