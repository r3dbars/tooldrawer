// Lets a tool that is ready on this device open again without a connection.
// Nothing is kept for somebody who only looks around: the service worker starts once
// a tool's model is on the device, then saves this site's own pages and code.
import { CODE_CHANNEL, isOfflineCode } from "../tools/offline-code.js";
import { ownedBuckets, sampleBucket } from "../tools/model-storage.js";

const code = new Set();
let ready, cleared = false, timer, listening = false, sending, channel, generation = 0;

// An identical reinstall must not be deleted by an old confirmation in another tab.
const versions = new Map();
const modelKey = id => id === "add-captions" ? "edit-video" : id;
export function modelVersion(id) {
  const key = modelKey(id);
  if (!versions.has(key)) versions.set(key, Symbol());
  return versions.get(key);
}
export function modelRemoved(id) {
  versions.delete(modelKey(id));
  try { channel?.postMessage({ removedModel: id }); } catch {}
}

// A paused tab can resume with a positive has() from before Clear cache.
// Do not reopen that bucket just to check the model line.
export async function savedCache(name) {
  const before = generation;
  if (await caches.has(name) && before === generation) return caches.open(name);
}

// Shared with the service worker. Check the same required keys as the model
// line, without creating buckets or reading response bodies. An empty cache,
// a saved sample or an unrelated runtime file is not a saved model.
export async function stillSaved(model) {
  if (!model || !ownedBuckets.includes(model.bucket) || model.bucket === sampleBucket ||
      !Array.isArray(model.urls) || !model.urls.length) return false;
  for (const url of model.urls) {
    if (typeof url !== "string" || !(await caches.match(url, { cacheName: model.bucket, ignoreVary: true }))?.ok) return false;
  }
  return true;
}

function reset() {
  versions.clear();
  generation++;
  ready = undefined;
  clearTimeout(timer);
}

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
    const model = ready;
    if (!await stillSaved(model)) {
      if (ready === model) ready = undefined;
      return;
    }
    if (ready !== model || !navigator.onLine) return;
    const workers = navigator.serviceWorker;
    if (!listening) {
      listening = true;
      // A new version has its own copy of the pages. Tell it about this one too.
      workers.addEventListener("controllerchange", later);
    }
    // A first registration can be waiting for /sw.js when another tab clears
    // the models. Let the installer verify the request after the script arrives.
    // Keep the installed address on upgrades so older tabs don't switch it back.
    const site = await workers.getRegistration("/");
    const path = site?.active?.scriptURL === location.origin + "/sw.js" ? "/sw.js" : "/sw.js?auto";
    // A missed clear can turn a legacy update into a first install.
    if (path === "/sw.js" && !await stillSaved(model) && ready === model) ready = undefined;
    if (ready !== model || !navigator.onLine) return;
    const registration = await workers.register(path, { updateViaCache: "none" });
    registration?.installing?.postMessage({ installModel: ready === model ? model : null });
    // ready can stay pending after a failed install or still name an old registration
    // after Clear cache. If this one isn't active yet, controllerchange retries the save.
    workers.ready.then(() => {
      // The path only. A question mark part or a # part can hold somebody's words.
      if (ready === model) registration.active?.postMessage({ keep: [...code], page: location.pathname, model });
    }).catch(() => {}); // The worker can become redundant before postMessage.
  } catch { /* Private windows and full disks refuse this. The tool works as before. */ }
}

// Call before a tool opens, so no worker's report is missed.
export function watchCode() {
  if (window.self !== window.top || !globalThis.isSecureContext || !navigator.serviceWorker) return;
  // A tab opened offline can miss its first save. The same model on reconnect
  // will not schedule another one through keepOffline.
  window.addEventListener("online", later);
  try {
    channel = new BroadcastChannel(CODE_CHANNEL);
    channel.onmessage = event => {
      if (event.data?.removedModel) return versions.delete(modelKey(event.data.removedModel));
      if (!event.data?.forget) return add(event.data);
      reset();
      document.dispatchEvent(new Event("td-cache-cleared"));
    };
    new PerformanceObserver(list => add(list.getEntries().map(e => e.name))).observe({ type: "resource", buffered: true });
  } catch { /* An older browser. */ }
}

// Whether the open tool's model is saved on this device. After Clear cache a check that
// began earlier can still say yes, so wait for one that says no.
export function keepOffline(model) {
  if (!model) cleared = false;
  if (!model || cleared || window.self !== window.top || !globalThis.isSecureContext || !navigator.serviceWorker) return;
  if (ready?.bucket === model.bucket && ready.urls.length === model.urls.length && ready.urls.every((url, i) => url === model.urls[i])) return;
  ready = model;
  later();
}


const wipe = async () => { await Promise.all((await caches.keys()).filter(name => name.startsWith("td-offline-")).map(name => caches.delete(name))); };

// The worker may be saving right now. It finishes that, deletes everything and says so.
export async function forgetOffline() {
  reset();
  cleared = true;
  channel?.postMessage({ forget: true });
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
    try { site.active.postMessage({ forget: true }, [port2]); }
    catch (error) {
      port1.close();
      if (error.name !== "InvalidStateError") throw error;
      resolve(); // Still unregister and wipe.
    }
  }));
  await soon(site?.unregister());
  await wipe();
  // An install that took longer can have saved more since.
  settled?.then(() => { if (!ready) return wipe(); }).catch(() => {});
}
