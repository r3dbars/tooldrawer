// Worker-local ownership of one *idle* device. Call within the existing
// td-klein lock. The caller supplies the trusted manifest and verified files.
function key(request, manifest, imageGrid) {
  if (request.action !== "generate" || request.retain !== true ||
      request.reference != null || request.handheld ||
      !manifest?.revision || request.revision !== manifest.revision) return;
  const { width, height } = imageGrid(request);
  return JSON.stringify([width, height, request.delivery, request.revision,
    Object.entries(manifest.files).map(([name, pin]) =>
      [name, pin.bytes, pin.sha256, pin.parts])]);
}

export function warmSlot({ imageGrid, destroy, visible,
  now = () => performance.now(), schedule = setTimeout, unschedule = clearTimeout }) {
  let idle;

  function discard(entry = idle) {
    if (!entry || idle !== entry) return;
    idle = undefined;
    unschedule(entry.timer);
    entry.checking?.resolve(null);
    destroy(entry.session);
  }

  // Only after a successful PNG. Copy metadata, never the request, Files,
  // output or job callbacks. Ownership transfers even on refusal.
  function park(session, request, manifest, entries, files) {
    discard();
    let saved = false;
    try {
      if (!visible() || session.error) return false;
      const identity = key(request, manifest, imageGrid);
      if (!identity || !entries.length || entries.length !== Object.keys(manifest.files).length ||
          new Set(entries.map(e => e.name)).size !== entries.length) return false;
      const inventory = [];
      for (const { name, handle } of entries) {
        const file = files[name];
        if (!Object.hasOwn(manifest.files, name) || !file || !handle ||
            file.size !== manifest.files[name].bytes ||
            !Number.isSafeInteger(file.lastModified) || file.lastModified <= 0) return false;
        inventory.push({ handle, size: file.size, stamp: file.lastModified });
      }
      const entry = { session, inventory, identity, deadline: now() + 60_000 };
      entry.timer = schedule(() => discard(entry), 60_000);
      idle = entry;
      saved = true;
      return true;
    } finally {
      if (!saved) destroy(session);
    }
  }

  // null means cold preparation with the original consent. Cancellation
  // throws so a stopped job can never fall through to a download.
  async function claim(request, manifest, signal) {
    signal.throwIfAborted();
    const entry = idle;
    if (!entry) return null;
    if (entry.checking) throw new Error("Warm check already running");
    const stopped = entry.checking = Promise.withResolvers();
    const cancel = () => {
      stopped.reject(signal.reason);
      discard(entry);
    };
    try {
      if (!visible() || now() >= entry.deadline ||
          entry.identity !== key(request, manifest, imageGrid)) return null;
      signal.throwIfAborted();
      signal.addEventListener("abort", cancel, { once: true });
      const checks = Promise.all(entry.inventory.map(async ({ handle, size, stamp }) => {
        try {
          const file = await handle.getFile();
          return file.size === size && file.lastModified === stamp;
        } catch {
          return false;
        }
      }));
      const matches = await Promise.race([checks, stopped.promise]);
      signal.throwIfAborted();
      if (!matches || idle !== entry || !visible() || now() >= entry.deadline ||
          entry.session.error || !matches.every(Boolean)) return null;
      idle = undefined;
      unschedule(entry.timer);
      return entry.session;
    } finally {
      signal.removeEventListener("abort", cancel);
      discard(entry);
    }
  }

  return { park, claim, invalidate: () => discard() };
}
