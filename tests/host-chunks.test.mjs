import test from "node:test";
import assert from "node:assert/strict";
import { save, setHostSave } from "../src/tools/controls.js";
import { installHostDownloads } from "../src/ui/host-download.js";

function setupHost(t) {
  t.after(() => {
    setHostSave(undefined);
    delete globalThis.document;
    delete globalThis.FileReader;
  });
  const buttons = [];
  globalThis.document = {
    body: { append() {} },
    createElement(tag) {
      const node = Object.assign(new EventTarget(), {
        append() {}, replaceChildren() {}, setAttribute() {}, remove() {}, focus() {},
        showModal() { this.open = true; },
        close(value = "") {
          this.open = false;
          this.returnValue = value;
          this.dispatchEvent(new Event("close"));
        },
      });
      if (tag === "button") buttons.push(node);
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
    getHostCapabilities: () => ({ downloadFile: {} }),
    async downloadFile({ contents }) {
      downloads.push(contents[0].resource.blob);
      return {};
    },
  });
  function click(label) {
    const button = buttons.find(node => node.textContent === label);
    assert.ok(button, `Missing button: ${label}`);
    return button.onclick();
  }
  return { reads, downloads, click };
}

test("host download preserves binary bytes across chunks and a padded tail", async t => {
  const { reads, downloads, click } = setupHost(t);
  const bytes = Buffer.alloc(6 * 1024 * 1024 + 17, Buffer.of(0, 255, 128, 1, 42));
  const saved = save(new Blob([bytes]), "sample.bin");
  assert.equal(reads.length, 0);
  assert.equal(downloads.length, 0);
  await click("Save via chat app");
  assert.equal(await saved, true);
  assert.equal(downloads.length, 1);
  const [encoded] = downloads;
  assert.ok(reads.length > 1, "expected multiple FileReader chunks");
  assert.ok(Buffer.from(encoded, "base64").equals(bytes), "download bytes changed");
  assert.ok(encoded === bytes.toString("base64"), "unexpected base64 padding or encoding");
});

test("closing host consent cancels without reading or sharing the file", async t => {
  const { reads, downloads, click } = setupHost(t);
  const saved = save(new Blob([Buffer.of(0, 255)]), "sample.bin");
  click("Close");
  assert.equal(await saved, false);
  assert.equal(reads.length, 0);
  assert.equal(downloads.length, 0);
});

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
