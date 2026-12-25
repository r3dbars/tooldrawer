// Lets a tool that is ready on this device open again without a connection.
// Nothing is kept for somebody who only looks around: the service worker starts once
// a tool's model is on the device, then saves this site's own pages and code.
import { CODE_CHANNEL, isOfflineCode } from "../tools/offline-code.js";

const code = new Set();
let ready = false, cleared = false, timer, listening = false, sending;

function add(names) {
  if (!Array.isArray(names)) return;
  const before = code.size;
  for (const name of names) if (typeof name === "string" && isOfflineCode(name, location.origin)) code.add(name);
  if (code.size > before) later();
}

function later() {
  if (!ready) return;
  clearTimeout(timer);
  timer = setTimeout(() => { sending = send(); }, 1000);
}

async function send() {
  if (!ready || !navigator.onLine) return;
  try {
    const workers = navigator.serviceWorker;
    if (!listening) {
      listening = true;
      // A new version has its own copy of the pages. Tell it about this one too.
      workers.addEventListener("controllerchange", later);
      window.addEventListener("online", later);
    }
    await workers.register("/sw.js", { updateViaCache: "none" });
    const { active } = await workers.ready;
    // The path only. A question mark part or a # part can hold somebody's words.
    if (ready) active.postMessage({ keep: [...code], page: location.pathname });
  } catch { /* Private windows and full disks refuse this. The tool works as before. */ }
}

// Call before a tool opens, so no worker's report is missed.
export function watchCode() {
  if (window.self !== window.top || !globalThis.isSecureContext || !navigator.serviceWorker) return;
  try {
    new BroadcastChannel(CODE_CHANNEL).onmessage = event => add(event.data);
    new PerformanceObserver(list => add(list.getEntries().map(e => e.name))).observe({ type: "resource", buffered: true });
  } catch { /* An older browser. */ }
}

// Whether the open tool's model is saved on this device. After Clear cache a check that
// began earlier can still say yes, so wait for one that says no.
export function keepOffline(saved) {
  if (!saved) cleared = false;
  if (!saved || cleared || ready || window.self !== window.top || !globalThis.isSecureContext || !navigator.serviceWorker) return;
  ready = true;
  later();
}

const soon = work => Promise.race([work, new Promise(resolve => setTimeout(resolve, 10_000))]);

// The worker may be saving right now. It finishes that, deletes everything and says so.
export async function forgetOffline() {
  ready = false;
  cleared = true;
  clearTimeout(timer);
  await soon(sending);
  const site = await navigator.serviceWorker?.getRegistration("/");
  if (site?.active) await soon(new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = resolve;
    site.active.postMessage({ forget: true }, [port2]);
  }));
  await site?.unregister();
  await Promise.all((await caches.keys()).filter(name => name.startsWith("td-offline-")).map(name => caches.delete(name)));
}
