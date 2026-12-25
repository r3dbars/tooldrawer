// Lets a tool that is ready on this device open again without a connection.
// Nothing is kept for somebody who only looks around: the service worker starts once
// a tool's model is on the device, then saves this site's own pages and code.
import { CODE_CHANNEL, isOfflineCode } from "../tools/offline-code.js";
import { ownedBuckets, sampleBucket } from "../tools/model-storage.js";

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
    // Another tab may have cleared every model while this one was offline.
    // Registering again would undo the unregister, even without a keep message.
    const names = await caches.keys();
    if (!names.some(name => name !== sampleBucket && ownedBuckets.includes(name))) {
      ready = false;
      return;
    }
    if (!ready) return;
    const workers = navigator.serviceWorker;
    if (!listening) {
      listening = true;
      // A new version has its own copy of the pages. Tell it about this one too.
      workers.addEventListener("controllerchange", later);
      window.addEventListener("online", later);
    }
    await workers.register("/sw.js", { updateViaCache: "none" });
    // Not awaited: after an install that failed, nothing is ever ready.
    // The path only. A question mark part or a # part can hold somebody's words.
    workers.ready.then(({ active }) => { if (ready) active.postMessage({ keep: [...code], page: location.pathname }); });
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


const wipe = async () => { await Promise.all((await caches.keys()).filter(name => name.startsWith("td-offline-")).map(name => caches.delete(name))); };

// The worker may be saving right now. It finishes that, deletes everything and says so.
export async function forgetOffline() {
  ready = false;
  cleared = true;
  clearTimeout(timer);
  // A stuck install holds up every step below, unregister() too. Three seconds for all of them.
  const limit = new Promise(resolve => setTimeout(resolve, 3000)), soon = work => Promise.race([work, limit]);
  await soon(sending);
  const site = await navigator.serviceWorker?.getRegistration("/"), coming = site?.installing ?? site?.waiting;
  // A version still installing would go on saving. It ends up active or, if it fails, redundant.
  const settled = coming && new Promise(resolve => {
    const look = () => { if (/^(?:activated|redundant)$/.test(coming.state)) resolve(); };
    coming.addEventListener("statechange", look);
    look();
  });
  await soon(settled);
  if (site?.active) await soon(new Promise(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = resolve;
    site.active.postMessage({ forget: true }, [port2]);
  }));
  await soon(site?.unregister());
  await wipe();
  // An install that took longer can have saved more since.
  settled?.then(() => { if (!ready) return wipe(); }).catch(() => {});
}
