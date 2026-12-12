import test from "node:test";
import assert from "node:assert/strict";
import { save, setHostSave } from "../src/tools/controls.js";
import { installHostDownloads } from "../src/ui/host-download.js";

test("host download preserves binary bytes across chunks and a padded tail", async t => {
  t.after(() => {
    setHostSave(undefined);
    delete globalThis.document;
    delete globalThis.FileReader;
  });
  globalThis.document = {
    body: { append() {} },
    createElement: () => ({
      style: {}, append() {}, prepend() {}, setAttribute() {}, remove() {},
      showModal() { this.returnValue = "save"; },
      addEventListener(_, done) { queueMicrotask(done); },
    }),
  };
  const reads = [];
  globalThis.FileReader = class {
    async readAsDataURL(part) {
      reads.push(part.size);
      this.result = "data:;base64," + Buffer.from(await part.arrayBuffer()).toString("base64");
      this.onload();
    }
  };
  let encoded;
  installHostDownloads({
    getHostCapabilities: () => ({ downloadFile: {} }),
    async downloadFile({ contents }) {
      encoded = contents[0].resource.blob;
      return {};
    },
  });

  const bytes = Buffer.alloc(6 * 1024 * 1024 + 17, Buffer.of(0, 255, 128, 1, 42));
  assert.equal(await save(new Blob([bytes]), "sample.bin"), true);
  assert.ok(reads.length > 1, "expected multiple FileReader chunks");
  assert.ok(Buffer.from(encoded, "base64").equals(bytes), "download bytes changed");
  assert.ok(encoded === bytes.toString("base64"), "unexpected base64 padding or encoding");
});
