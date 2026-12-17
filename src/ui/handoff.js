// Consume a matching drop exactly once. Also sweep abandoned drops on later
// visits, even when the original tab never reached Transcribe.
export async function takeAudio(token, purge = false) {
  if (!token && indexedDB.databases &&
      !(await indexedDB.databases()).some(db => db.name === "tooldrawer-handoff")) return;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("tooldrawer-handoff", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onerror = () => reject(req.error);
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
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function pickupAudioHandoff(token, state, tool) {
  let expired = false;
  const fail = () => {
    expired = true;
    tool?.handoffFailed();
  };
  const timer = setTimeout(fail, 15000);
  try {
    const record = await takeAudio(token);
    if (expired || state.activeTab !== "transcribe") return;
    if (!record?.file || Date.now() - record.savedAt > 120000) return fail();
    const file = record.file instanceof File ? record.file :
      new File([record.file], record.name || "audio", { type: record.type || "audio/mpeg" });
    tool?.transcribeFile(file);
  } catch {
    if (!expired) fail();
  } finally {
    clearTimeout(timer);
  }
}
