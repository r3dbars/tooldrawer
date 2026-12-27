// Website jobs always take priority. Announce use to other tabs without
// waiting for a lock before starting a recording, job or model preload.
const name = "td-model-in-use";
const active = new Map();
export function markModelUse(owner, busy) {
  if (!busy) {
    active.get(owner)?.();
    active.delete(owner);
  } else if (!active.has(owner)) {
    const held = new Promise(resolve => active.set(owner, resolve));
    try {
      navigator.locks?.request(name, { mode: "shared" }, () => held).catch(() => {});
    } catch { /* Local job checks still apply when storage is blocked. */ }
  }
}

export async function modelInUse(state, app, locks = navigator.locks) {
  // Recheck after every asynchronous step, including the last download.
  const { held, pending } = await locks.query();
  // Older model workers also announce their per-file cache fills.
  const occupied = [...held, ...pending].some(lock => lock.name === name || lock.name.startsWith("tooldrawer:"));
  return active.size > 0 || occupied ||
    app.inert || app.classList.contains("busy") || !!state.pendingTab ||
    [...state.mountedTools.values()].some(tool => tool.modelBusy || tool.isRecording);
}
