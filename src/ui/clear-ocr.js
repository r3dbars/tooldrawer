// Tesseract 6 uses idb-keyval's default database. Never clear the store
// itself: other libraries may own keys alongside the public English model.
export async function clearOCR() {
  const name = "keyval-store";
  if (indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === name)) return;
  await new Promise((resolve, reject) => {
    const req = indexedDB.open(name);
    req.onupgradeneeded = () => {
      // Absent database on browsers without indexedDB.databases().
      req.transaction.abort();
      resolve();
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("Storage blocked"));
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
