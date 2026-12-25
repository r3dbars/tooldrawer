import test from "node:test";
import assert from "node:assert/strict";
import { save, setHostSave } from "../src/tools/controls.js";
import { installHostDownloads } from "../src/ui/host-download.js";

function setupHost(t, mode = "allow", host) {
  t.after(() => {
    setHostSave(undefined);
    delete globalThis.document;
    delete globalThis.FileReader;
  });
  const buttons = [], notes = [], links = [], fields = [];
  const notice = { textContent: "" };
  globalThis.document = {
    body: { append() {} },
    getElementById: id => id === "saveNotice" ? notice : null,
    querySelector: () => ({ dataset: { panel: "clean-audio" } }),
    createElement(tag) {
      const node = Object.assign(new EventTarget(), {
        append(...nodes) { notes.push(...nodes.filter(value => typeof value === "string")); },
        insertBefore() {}, replaceChildren() {}, setAttribute() {}, remove() {}, focus() {},
        showModal() { this.open = true; },
        close(value = "") {
          this.open = false;
          this.returnValue = value;
          this.dispatchEvent(new Event("close"));
        },
      });
      if (tag === "button") buttons.push(node);
      if (tag === "a") links.push(node);
      if (tag === "textarea") fields.push(node);
      return node;
    },
  };
  const reads = [];
  globalThis.FileReader = class {
    async readAsDataURL(part) {
      reads.push(part.size);
      this.result = "data:;base64," + Buffer.from(await part.arrayBuffer()).toString("base64");
      this.onload();
    }
  };
  const downloads = [];
  installHostDownloads({
    getHostVersion: () => ({ name: host }),
    getHostCapabilities: () => mode === "missing" ? {} : { downloadFile: {} },
    async downloadFile({ contents }) {
      downloads.push(contents[0].resource.blob);
      return { isError: mode === "refused" };
    },
  });
  function click(label) {
    const button = buttons.find(node => node.textContent === label);
    assert.ok(button, `Missing button: ${label}`);
    return button.onclick();
  }
  return { reads, downloads, click, notes, links, fields, notice };
}

test("host download preserves binary bytes across chunks and a padded tail", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { reads, downloads, click, notice } = setupHost(t);
  const bytes = Buffer.alloc(6 * 1024 * 1024 + 17, Buffer.of(0, 255, 128, 1, 42));
  const saved = save(new Blob([bytes]), "sample.bin");
  assert.equal(reads.length, 0);
  assert.equal(downloads.length, 0);
  await click("Save via chat app");
  assert.equal(await saved, true);
  assert.equal(notice.textContent, "Saved");
  t.mock.timers.tick(2000);
  assert.equal(notice.textContent, "");
  assert.equal(downloads.length, 1);
  const [encoded] = downloads;
  assert.ok(reads.length > 1, "expected multiple FileReader chunks");
  assert.ok(Buffer.from(encoded, "base64").equals(bytes), "download bytes changed");
  assert.ok(encoded === bytes.toString("base64"), "unexpected base64 padding or encoding");
});

test("closing host consent cancels without reading or sharing the file", async t => {
  const { reads, downloads, click, notice } = setupHost(t);
  const saved = save(new Blob([Buffer.of(0, 255)]), "sample.bin");
  click("Close");
  assert.equal(await saved, false);
  assert.equal(notice.textContent, "");
  assert.equal(reads.length, 0);
  assert.equal(downloads.length, 0);
});

for (const action of ["close", "host", "click", "contextmenu", "dragstart", "auxclick"]) {
  test("direct download URL lifetime after " + action, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { links, click, downloads } = setupHost(t, "allow", "ChatGPT");
    const revoked = [];
    t.mock.method(URL, "createObjectURL", () => "blob:original");
    t.mock.method(URL, "revokeObjectURL", url => revoked.push(url));
    const saved = save(new Blob(["sample"]), "sample.bin");
    const [link] = links;
    assert.equal(link.href, "blob:original");
    const used = action !== "close" && action !== "host";
    if (used) link["on" + action]();
    t.mock.timers.tick(61000);
    assert.deepEqual(revoked, [], "link must work while dialog is open");
    if (action === "host") await click("Save via chat app");
    else click("Close");
    assert.equal(await saved, action === "host");
    assert.equal(downloads.length, action === "host" ? 1 : 0);
    assert.deepEqual(revoked, used ? [] : ["blob:original"]);
    link.href = "blob:changed";
    t.mock.timers.tick(59999);
    assert.deepEqual(revoked, used ? [] : ["blob:original"]);
    t.mock.timers.tick(1);
    assert.deepEqual(revoked, ["blob:original"]);
  });
}

test("stopping during the first chunk aborts the read and skips the host", async t => {
  const { reads, downloads, click } = setupHost(t);
  let aborted = false;
  globalThis.FileReader = class {
    readAsDataURL(part) { reads.push(part.size); }
    abort() {
      aborted = true;
      this.onabort();
    }
  };
  const saved = save(new Blob([new Uint8Array(4 * 1024 * 1024)]), "sample.bin");
  const encoding = click("Save via chat app");
  assert.equal(reads.length, 1);
  click("Stop waiting");
  assert.equal(await saved, false);
  assert.equal(aborted, true);
  await encoding;
  assert.equal(reads.length, 1);
  assert.equal(downloads.length, 0);
});

test("stopping after two chunks never dispatches a partial or late file", async t => {
  const { reads, downloads, click } = setupHost(t);
  let third;
  const waiting = new Promise(resolve => { third = resolve; });
  globalThis.FileReader = class {
    readAsDataURL(part) {
      reads.push(part.size);
      if (reads.length === 3) return third();
      this.result = "data:;base64,AAAA";
      this.onload();
    }
    abort() { this.onabort(); }
  };
  const saved = save(new Blob([new Uint8Array(7 * 1024 * 1024)]), "sample.bin");
  const encoding = click("Save via chat app");
  await waiting;
  click("Stop waiting");
  await encoding;
  assert.equal(await saved, false);
  assert.equal(reads.length, 3);
  assert.deepEqual(downloads, []);
});

test("large binary preflight warns and exposes only the tool URL before any read", async t => {
  const { notes, links, reads, downloads, click } = setupHost(t);
  const blob = new Blob([], { type: "audio/wav" });
  Object.defineProperty(blob, "size", { value: 55 * 1024 * 1024 });
  const saved = save(blob, "synthetic.wav");
  assert.match(notes.join(""), /55 MiB.*extra memory/);
  assert.equal(links[0].href, "https://tooldrawer.app/clean-audio");
  click("Close");
  assert.equal(await saved, false);
  assert.deepEqual(reads, []);
  assert.deepEqual(downloads, []);
});

for (const mode of ["missing", "refused"]) {
  for (const [name, type, text] of [
    ["captions.srt", "text/plain", "1\n00:00:00,000 --> 00:00:01,000\nA red kite."],
    ["spreadsheet.csv", "text/csv", "Merchant,Total\r\nBlue Kite,12.34"],
  ]) {
    test(mode + " host download preserves " + name + " for manual copy", async t => {
      const { fields, downloads, click } = setupHost(t, mode);
      const saved = save(new Blob([text], { type }), name);
      if (mode === "refused") await click("Save via chat app");
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(fields[0].readOnly, true);
      assert.equal(fields[0].value, text);
      click("Close");
      assert.equal(await saved, false);
      assert.equal(downloads.length, mode === "missing" ? 0 : 1);
    });
  }
}
