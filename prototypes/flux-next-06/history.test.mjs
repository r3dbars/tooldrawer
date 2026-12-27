import test from "node:test";
import assert from "node:assert/strict";
import { resolveObjectURL } from "node:buffer";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { mountHistory } from "./history.mjs";
import { historyStore, imageOnly, prepend, limit, count } from "./storage.mjs";

function chunk(type, bytes = Buffer.alloc(0)) {
  const data = Buffer.concat([Buffer.from(type), bytes]);
  const out = Buffer.alloc(data.length + 8);
  out.writeUInt32BE(bytes.length);
  data.copy(out, 4);
  out.writeUInt32BE(crc32(data), data.length + 4);
  return out;
}
function sample(red = 90) {
  return new File([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.from("00000001000000010802000000", "hex")),
    chunk("tEXt", Buffer.from("prompt\0private")),
    chunk("IDAT", deflateSync(Buffer.from([0, red, 10, 20]))),
    chunk("IEND"), "private",
  ], "private.png", { type: "image/png" });
}

// No browser or profile. Check the actual decompressed RGB scanline separately.
let closed = 0;
globalThis.createImageBitmap = async () => ({ close() { closed++; } });
async function pixel(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.equal(bytes.includes("private"), false);
  assert.equal(blob.name, undefined);
  assert.equal(blob.type, "image/png");
  const scan = inflateSync(bytes.subarray(41, 41 + bytes.readUInt32BE(33)));
  assert.deepEqual([...scan], [0, scan[1], 10, 20]);
  return scan[1];
}

test("keeps pixels, removes metadata, rejects invalid or oversized input", async () => {
  assert.equal(await pixel(await imageOnly(sample())), 90);
  assert.equal(closed, 1);
  await assert.rejects(imageOnly(new Blob(["bad"], { type: "image/png" })));
  await assert.rejects(imageOnly(new Blob([new Uint8Array(limit + 1)], { type: "image/png" })));
  await assert.rejects(imageOnly(new Blob([sample()], { type: "image/jpeg" })));
});

test("newest contiguous entries fit both limits", () => {
  const older = { png: { size: 1 } };
  assert.equal(prepend([older], { size: limit }).length, 1);
  assert.equal(prepend([older], { size: limit - 1 }).length, 2);
  assert.equal(prepend([older, { png: { size: limit } }, older], { size: 1 }).length, 2);
  assert.equal(prepend(Array(12).fill(older), { size: 1 }).length, count);
});

class Element {
  children = [];
  style = {};
  append(...items) { this.children.push(...items); }
  prepend(item) { this.children.unshift(item); }
  replaceChildren(...items) { this.children = items; }
  setAttribute(name, value) { this[name] = value; }
  remove() { this.removed = true; }
  focus() {}
}
globalThis.document = { createElement: () => new Element() };
function panel(store) {
  const host = new Element();
  const opened = [];
  const api = mountHistory(host, png => opened.push(png), store);
  const [label, , status, list, clear, confirmation, manage] = host.children[0].children;
  const [toggle] = label.children;
  const [cancel, confirm] = confirmation.children[0].children;
  return {
    ...api, opened, status, list, clear, cancel, confirm, manage, toggle,
    remember: png => api.beginImage()(png),
    url: i => list.children[i].children[0].children[0].src,
    enable(value = true) { toggle.checked = value; return toggle.onchange(); },
  };
}

test("off by default, remount, reopen, eviction, delete, hide, clear and disposal", async () => {
  let rows = [], calls = 0;
  const store = async change => {
    calls++;
    if (change) rows = structuredClone(change(rows));
    return rows;
  };
  const first = panel(store);
  assert.equal(await first.remember(sample()), false);
  assert.equal(calls, 0);
  await first.enable();
  await first.remember(sample(1));
  const oldest = first.url(0);
  assert.ok(resolveObjectURL(oldest));
  await Promise.all(Array.from({ length: count }, (_, i) => first.remember(sample(i + 2))));
  assert.equal(resolveObjectURL(oldest), undefined);
  assert.equal(rows.length, count);
  assert.deepEqual(Object.keys(rows[0]), ["id", "png"]);
  const urls = rows.map((_, i) => first.url(i));
  first.dispose();
  for (const url of urls) assert.equal(resolveObjectURL(url), undefined);

  const next = panel(store);
  assert.equal(next.list.children.length, 0);
  await next.enable();
  await next.list.children[0].children[0].onclick();
  assert.equal(await pixel(next.opened[0]), count + 1);
  const removed = next.url(0);
  await next.list.children[0].children[1].onclick();
  assert.equal(resolveObjectURL(removed), undefined);
  const hidden = next.url(0);
  next.enable(false);
  assert.equal(resolveObjectURL(hidden), undefined);
  assert.equal(rows.length, count - 1);
  await next.enable();
  next.clear.onclick();
  next.cancel.onclick();
  assert.equal(rows.length, count - 1);
  const cleared = next.url(0);
  next.clear.onclick();
  await next.confirm.onclick();
  assert.equal(resolveObjectURL(cleared), undefined);
  assert.deepEqual(rows, []);
  next.dispose();
});

test("transaction abort after put preserves the old preview and supports retry", async () => {
  let saved, full = false;
  globalThis.indexedDB = {
    open() {
      const request = { result: { close() {}, transaction() {
        const read = { result: saved };
        let staged, writing = false;
        const tx = { objectStore: () => ({
          get: () => read,
          put(rows) { staged = rows; writing = true; },
          delete() { writing = true; },
        }) };
        queueMicrotask(() => {
          read.onsuccess();
          if (writing && full) {
            tx.error = new DOMException("private", "QuotaExceededError");
            tx.onabort();
          } else {
            if (writing) saved = staged;
            tx.oncomplete();
          }
        });
        return tx;
      } } };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  const view = panel(historyStore);
  await view.enable();
  await view.remember(sample(1));
  const previous = view.url(0);
  full = true;
  assert.equal(await view.remember(sample(2)), false);
  assert.match(view.status.textContent, /full.*Save PNG/);
  assert.equal(view.url(0), previous);
  assert.equal(await pixel(saved[0].png), 1);
  full = false;
  assert.equal(await view.remember(sample(2)), true);
  assert.equal(await pixel(saved[0].png), 2);
  view.clear.onclick();
  await view.confirm.onclick();
  assert.equal(saved, undefined);
  view.dispose();
});

test("late reads and encodes cannot repopulate a closed panel", async () => {
  const read = Promise.withResolvers();
  const view = panel(() => read.promise);
  const loading = view.enable();
  await Promise.resolve();
  view.dispose();
  read.resolve([{ id: "late", png: sample() }]);
  assert.equal(await loading, false);
  assert.equal(view.list.children.length, 0);
  let writes = 0;
  const other = panel(change => { if (change) writes++; return []; });
  await other.enable();
  const pending = other.remember(sample());
  await Promise.resolve();
  other.enable(false);
  assert.equal(await pending, false);
  assert.equal(writes, 0);
  other.dispose();
});

test("blocked storage reports a safe message and closes late connections", async () => {
  let request, closed = false;
  globalThis.indexedDB = { open() {
    request = { result: { close() { closed = true; } } };
    queueMicrotask(() => request.onblocked());
    return request;
  } };
  const view = panel(historyStore);
  assert.equal(await view.enable(), false);
  assert.match(view.status.textContent, /Save PNG/);
  request.onsuccess();
  assert.equal(closed, true);
  view.dispose();
});

test("view, reopen and erase without authorizing future writes", async () => {
  let rows = [1, 2].map(id => ({ id, png: sample(id) })), writes = 0;
  const view = panel(async change => {
    if (change) { writes++; rows = change(rows); }
    return rows;
  });
  view.toggle.checked = true; // A browser restoring the control isn't consent.
  assert.equal(await view.remember(sample()), false);
  view.toggle.checked = false;
  await view.manage.onclick();
  assert.match(view.status.textContent, /2 saved images.*KiB/);
  const [open, remove] = view.list.children[0].children;
  await open.onclick();
  assert.equal(view.opened.length, 1);
  assert.equal(await view.remember(sample()), false);
  assert.equal(writes, 0);
  await remove.onclick();
  await open.onclick();
  assert.equal(view.opened.length, 1);
  assert.deepEqual(rows.map(row => row.id), [2]);
  view.clear.onclick();
  const clearing = view.confirm.onclick();
  view.manage.onclick(); // Hiding the list must not cancel an agreed deletion.
  await clearing;
  assert.deepEqual(rows, []);
  assert.equal(view.toggle.checked, false);
  assert.equal(writes, 2);
  view.dispose();
});

test("opting out aborts a staged IndexedDB save before commit", async () => {
  const staged = Promise.withResolvers();
  let aborted = false;
  globalThis.indexedDB = { open() {
    const request = { result: { close() {}, transaction() {
      const read = {};
      const tx = {
        objectStore: () => ({ get: () => read, put: () => staged.resolve() }),
        abort() { aborted = true; tx.onabort(); },
      };
      queueMicrotask(() => { read.onsuccess(); });
      return tx;
    } } };
    queueMicrotask(() => request.onsuccess());
    return request;
  } };
  const view = panel((change, signal) => change ? historyStore(change, signal) : []);
  await view.enable();
  const saving = view.remember(sample());
  await staged.promise;
  view.enable(false);
  assert.equal(await saving, false);
  assert.equal(aborted, true);
  assert.equal(view.list.children.length, 0);
  view.dispose();
});

test("a failed deletion keeps the image and offers retry without exposing errors", async () => {
  const view = panel(change => {
    if (change) throw new Error("private.png");
    return [{ id: "one", png: sample() }];
  });
  await view.manage.onclick();
  const url = view.url(0);
  view.clear.onclick();
  assert.equal(await view.confirm.onclick(), false);
  assert.equal(view.clear.hidden, false);
  assert.equal(view.url(0), url);
  assert.equal(view.status.textContent, "Couldn’t delete saved images. Try again.");
  view.dispose();
});

test("consent covers only images started and finished within the same opt-in", async () => {
  let writes = 0;
  const view = panel(change => { if (change) writes++; return []; });
  const before = view.beginImage();
  await view.enable();
  assert.equal(await before(sample()), false);
  const during = view.beginImage();
  view.enable(false);
  await view.enable();
  assert.equal(await during(sample()), false);
  assert.equal(await view.remember({ size: limit + 1 }), false);
  assert.match(view.status.textContent, /too large.*Save PNG/);
  assert.equal(writes, 0);
  view.dispose();
});
