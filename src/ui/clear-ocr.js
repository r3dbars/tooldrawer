import { reportError } from "./metrics.js";

// Tesseract 6 uses idb-keyval's default database. Never clear the store
// itself: other libraries may own keys alongside the public English model.
export async function clearOCR() {
  try {
    await clearStore();
  } catch (err) {
    // The caller only shows that clearing was denied. Keep the real reason.
    reportError("storage", err, { model_id: "ocr", err_site: "clear_ocr" });
    throw err;
  }
}

async function clearStore() {
  const name = "keyval-store";
  // An opaque card has no IndexedDB. Skip databases() there, which Chrome also
  // reports as an unhandled rejection, and let open() throw.
  if (indexedDB.databases && globalThis.origin !== "null" && !(await indexedDB.databases()).some(db => db.name === name)) return;
  await new Promise((resolve, reject) => {
    const req = indexedDB.open(name);
    req.onupgradeneeded = () => {
      // Absent database on browsers without indexedDB.databases().
      req.transaction.abort();
      resolve();
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(Object.assign(new Error("Storage blocked"), { code: "storage_blocked" }));
    req.onsuccess = () => {
      const db = req.result;
      try {
        if (!db.objectStoreNames.contains("keyval")) return resolve();
        const tx = db.transaction("keyval", "readwrite");
        const cursor = tx.objectStore("keyval").openKeyCursor();
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (!entry) return;
          if (/^tooldrawer-ocr-[0-9a-f]{64}\/eng\.traineddata$/.test(entry.key))
            entry.source.delete(entry.key);
          entry.continue();
        };
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}
