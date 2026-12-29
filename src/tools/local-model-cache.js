import { BLOCK_BYTES } from "./delivery-policy.js";
import { localModel, localModelPart } from "./local-model.js";

function fail(code) {
  throw Object.assign(Error("Could not use the saved model."), { code });
}

async function optional(action) {
  try { return await action(); }
  catch (error) { if (error?.name !== "NotFoundError") throw error; }
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

// A reader can ignore its signal. Stop waiting so repair's finally block
// closes the file and the next tab can recover the verified prefix.
async function waitForPart(source, signal) {
  if (!signal) return source;
  let stop;
  try {
    return await Promise.race([source, new Promise((_, reject) => {
      stop = () => reject(signal.reason);
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    })]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

// Complete receipts match public/flux/engine.js. A partial receipt binds the
// gaps as well as the pins. Neither substitutes for reading the actual blocks.
async function receipt(model, name, file, state) {
  if (!state.verified || !Number.isSafeInteger(file?.lastModified) || file.lastModified <= 0)
    return;
  const pin = model.files[name];
  const fields = [
    state.ready ? "verified-v1" : "partial-v1", model.revision, name, pin.sha256,
    BLOCK_BYTES, pin.bytes, pin.parts, file.lastModified,
  ];
  if (!state.ready) fields.push(file.size, state.missing);
  return digest(new TextEncoder().encode(JSON.stringify(fields)));
}

async function remember(dir, marker, value) {
  let writer;
  try {
    const handle = await dir.getFileHandle(marker, { create: true });
    writer = await handle.createWritable();
    await writer.write(value);
    await writer.close();
    return true;
  } catch {
    // Even a full disk must not prevent use of independently verified bytes.
    await writer?.abort().catch(() => {});
    return false;
  }
}

// Dedicated worker. Supply a trusted manifest, never keys from the UI. Keep
// the existing preview's directory and lock when given a fluxPreviewModel.
// No handle or approval survives an operation, including a failed transfer.
//
// inspect() and recover() report physical bytes (stored, verified, total)
// once per pin. entries[name].missing lists zero-based blocks to replace.
// ready means all pinned blocks and lengths passed this scan, independently
// of receipt persistence. invalidate(names) forgets only the receipts.
// evict(names) also deletes those files. Both require exact manifest names.
export function createLocalModelCache(entry, { opfs, locks } = {}) {
  const model = localModel(entry);
  const { revision, files } = model;
  const key = entry.cacheKey ?? "td-model-" + revision;
  if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(key)) fail("invalid");
  const lockName = key.startsWith("klein-") ? "td-klein" : "td-model:" + key;
  const groups = new Map();
  for (const [name, pin] of Object.entries(files)) {
    const group = groups.get(pin.sha256);
    if (group) {
      if (pin.bytes !== group.pin.bytes || pin.parts.some((hash, i) => hash !== group.pin.parts[i]))
        fail("invalid");
      group.names.push(name);
    } else {
      groups.set(pin.sha256, { name, names: [name], pin, marker: "verified-" + pin.sha256 });
    }
  }

  async function exclusive(create, work) {
    const manager = locks === undefined ? globalThis.navigator?.locks : locks;
    if (!manager?.request) fail("unavailable");
    return manager.request(lockName, { ifAvailable: true }, async lock => {
      if (!lock) fail("busy");
      const storage = opfs === undefined ? globalThis.navigator?.storage : opfs;
      if (!storage?.getDirectory) fail("unavailable");
      const root = await storage.getDirectory();
      const dir = create ? await root.getDirectoryHandle(key, { create: true })
        : await optional(() => root.getDirectoryHandle(key));
      return work(dir);
    });
  }

  async function scan(dir, { name, pin, marker }, signal) {
    const handle = dir && await optional(() => dir.getFileHandle(pin.sha256));
    const file = handle && await handle.getFile();
    const size = file?.size ?? 0;
    let verified = 0;
    const missing = [];
    for (let index = 0; index < pin.parts.length; index++) {
      signal?.throwIfAborted();
      const part = localModelPart(model, name, index);
      const end = part.at + part.bytes;
      if (end <= size) {
        const bytes = await file.slice(part.at, end).arrayBuffer();
        if (bytes.byteLength !== part.bytes) fail("read");
        if (await digest(bytes) === part.sha256Base64) {
          verified += part.bytes;
          continue;
        }
      }
      missing.push(index);
    }
    const ready = !missing.length && size === pin.bytes;
    const state = { size, verified, missing, ready, receipt: "missing" };
    const expected = await receipt(model, name, file, state);
    if (dir) {
      try {
        const saved = await (await dir.getFileHandle(marker)).getFile();
        const matches = expected && saved.size === expected.length && await saved.text() === expected;
        state.receipt = matches ? (ready ? "complete" : "partial") : "stale";
      } catch (error) {
        if (error?.name !== "NotFoundError") state.receipt = "stale";
      }
    }
    return { state, file, expected };
  }

  async function repair(dir, { name, pin }, missing, readPart, signal) {
    const handle = await dir.getFileHandle(pin.sha256, { create: true });
    const stream = await handle.createSyncAccessHandle();
    try {
      signal?.throwIfAborted();
      if (stream.getSize() > pin.bytes) {
        stream.truncate(pin.bytes);
        stream.flush();
      }
      for (const index of missing) {
        signal?.throwIfAborted();
        const part = localModelPart(model, name, index);
        const source = await waitForPart(readPart({ name, index, ...part }, signal), signal);
        signal?.throwIfAborted();
        if (!(source instanceof Uint8Array) || source.length !== part.bytes) fail("integrity");
        const bytes = new Uint8Array(source);
        if (await digest(bytes) !== part.sha256Base64) fail("integrity");
        signal?.throwIfAborted();
        if (stream.write(bytes, { at: part.at }) !== part.bytes) fail("write");
        stream.flush();
      }
    } finally {
      stream.close();
    }
  }

  async function recoverFile(dir, group, readPart, signal) {
    let result = await scan(dir, group, signal);
    signal?.throwIfAborted();
    const { marker } = group;
    const write = !result.state.ready && (readPart !== undefined || !result.state.missing.length);
    if (write || result.state.receipt === "stale") {
      // If invalidation fails, leave the model untouched.
      await optional(() => dir.removeEntry(marker));
      result.state.receipt = "missing";
    }
    if (write) {
      try {
        await repair(dir, group, result.state.missing, readPart, signal);
      } catch (error) {
        // A failed flush must not publish a complete receipt. On cancellation
        // leave the next tab to rescan instead of delaying lock release.
        if (!signal?.aborted) {
          const partial = await scan(dir, group, signal);
          if (!partial.state.ready && partial.expected) await remember(dir, marker, partial.expected);
        }
        throw error;
      }
      result = await scan(dir, group, signal);
      if (!result.state.ready) fail("write");
    }
    if (result.expected && result.state.receipt === "missing" &&
        await remember(dir, marker, result.expected))
      result.state.receipt = result.state.ready ? "complete" : "partial";
    return result;
  }

  // inspect is read-only. recover can rebuild receipts offline. Supply a
  // bounded readPart({name, index, at, bytes, sha256Base64}, signal) returning
  // a Uint8Array and approvedRevision after consent. The reader owns timeouts.
  // use receives only verified snapshots and holds the lock through inference.
  async function check(recover, { approvedRevision, readPart, signal, use } = {}) {
    signal?.throwIfAborted();
    const transfer = recover && approvedRevision === revision && typeof readPart === "function";
    return exclusive(transfer, async dir => {
      const entries = Object.create(null), snapshots = Object.create(null);
      let stored = 0, verified = 0, total = 0, ready = true;
      for (const group of groups.values()) {
        const { names, pin } = group;
        const { state, file } = recover && dir
          ? await recoverFile(dir, group, transfer ? readPart : undefined, signal)
          : await scan(dir, group, signal);
        ready &&= state.ready;
        stored += Math.min(state.size, pin.bytes);
        verified += state.verified;
        total += pin.bytes;
        for (const name of names) {
          entries[name] = state;
          if (state.ready) snapshots[name] = file;
        }
      }
      signal?.throwIfAborted();
      const summary = { revision, stored, verified, total, ready, entries };
      if (recover && ready && use) summary.result = await use(snapshots);
      return summary;
    });
  }

  // Select whole manifest files. Never enumerate or recursively delete a
  // directory. An alias still used by an unselected entry keeps its bytes.
  function remove(names, evict) {
    if (!Array.isArray(names) || !names.length) fail("invalid");
    const selected = new Set(names);
    for (const name of selected)
      if (typeof name !== "string" || !Object.hasOwn(files, name)) fail("invalid");
    return exclusive(false, async dir => {
      let removed = 0, invalidated = 0, shared = 0;
      for (const group of groups.values()) {
        if (!dir || !group.names.some(name => selected.has(name))) continue;
        if (evict && !group.names.every(name => selected.has(name))) {
          shared++;
          continue;
        }
        await optional(async () => { await dir.removeEntry(group.marker); invalidated++; });
        if (evict) await optional(async () => { await dir.removeEntry(group.pin.sha256); removed++; });
      }
      return { removed, invalidated, shared };
    });
  }

  return {
    inspect: ({ signal } = {}) => check(false, { signal }),
    recover: options => check(true, options),
    invalidate: names => remove(names, false),
    evict: names => remove(names, true),
  };
}
