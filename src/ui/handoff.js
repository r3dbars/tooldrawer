import { reportError } from "./metrics.js";

// A parked file lives in IndexedDB. Report a storage failure with its original
// name and message, and mark a generic one as an IndexedDB failure. Remember it
// so the pickup below does not report the same failure again.
const reported = new WeakSet();
function storageFailed(err) {
  try {
    const generic = err && typeof err === "object" && !["AbortError", "QuotaExceededError", "SecurityError", "TimeoutError"].includes(err.name);
    // Copy the fields: DOMException getters reject a derived object.
    reportError("storage", generic ? { name: err.name, message: err.message, code: "idb_failed" } : err, { tool: "transcribe", err_site: "file_handoff" });
    if (err && typeof err === "object") reported.add(err);
  } catch {}
}

// Consume a matching drop exactly once. Also sweep abandoned drops on later
// visits, even when the original tab never reached Transcribe.
export async function takeAudio(token, purge = false) {
  // An opaque card has no IndexedDB. Chrome reports a rejected databases()
  // there as a second, reasonless unhandled rejection, so let open() throw.
  // A blocked databases() leaves nothing this sweep can clear.
  if (!token && indexedDB.databases && globalThis.origin !== "null") {
    let dbs;
    try { dbs = await indexedDB.databases(); } catch { return; }
    if (!dbs.some(db => db.name === "tooldrawer-handoff")) return;
  }
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("tooldrawer-handoff", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onerror = () => {
      storageFailed(req.error);
      reject(req.error);
    };
    req.onsuccess = () => {
      const db = req.result;
      try {
        const tx = db.transaction("files", "readwrite");
        const store = tx.objectStore("files");
        const read = store.get("audio");
        let match;
        read.onsuccess = () => {
          const record = read.result;
          if (!record) return;
          const age = Date.now() - record.savedAt;
          if (!purge && age >= 0 && age <= 120000) {
            if (!token || token !== record.token) return;
            match = record;
          }
          store.delete("audio");
        };
        tx.oncomplete = () => resolve(match);
        tx.onabort = () => {
          storageFailed(tx.error);
          reject(tx.error);
        };
      } catch (error) {
        storageFailed(error);
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function pickupAudioHandoff(token, state, tool) {
  let expired = false;
  const fail = reason => {
    expired = true;
    // A record that is missing, too old or never arrived has no error of its own.
    if (!(reason && typeof reason === "object" && reported.has(reason)))
      reportError("input_read", reason ?? { name: "TimeoutError", message: "Audio handoff timed out" }, { tool: "transcribe" });
    tool?.handoffFailed();
  };
  const timer = setTimeout(fail, 15000);
  try {
    const record = await takeAudio(token);
    if (expired || state.activeTab !== "transcribe") return;
    if (!record?.file || Date.now() - record.savedAt > 120000)
      return fail({ name: "NotFoundError", message: "Audio handoff missing or expired", code: "empty_input" });
    const file = record.file instanceof File ? record.file :
      new File([record.file], record.name || "audio", { type: record.type || "audio/mpeg" });
    tool?.transcribeFile(file, "other");
  } catch (error) {
    if (!expired) fail(error);
  } finally {
    clearTimeout(timer);
  }
}
