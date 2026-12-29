// The video editor, its styles, its sample and its media library live in one
// file that the website and the chat panels fetch on first use. These tests
// fail if any of it slips back into what every visitor downloads.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { withBuildFiles } from "./build-output.mjs";
import { directoryIds } from "../src/edition.js";
import { ENTRIES, exportsOf } from "../scripts/edit-video-asset.mjs";
import { measurePage, workerFetcher } from "../scripts/loop/page-bytes.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const built = existsSync(new URL("../src/worker/html.generated.js", import.meta.url));
const skip = !built && "run npm run build:ui first";
const load = async () => withBuildFiles(await import("../src/worker/html.generated.js"));
const editorOf = gen => Object.keys(gen.CHUNKS).filter(name => name.startsWith("/edit-video-local-"));

// Text that only the media library and the editor's styles contain.
const MEDIA = "options.formats must be", EDITOR = ".ev-text";

test("the editor and the media library stay out of every page and both chat documents", { skip }, async () => {
  const gen = await load();
  const [name, ...more] = editorOf(gen);
  assert.ok(name && !more.length, "one editor file");
  // Both markers are really in the file, so their absence elsewhere means something.
  assert.ok(gen.CHUNKS[name].includes(MEDIA) && gen.CHUNKS[name].includes(EDITOR));

  const first = { UI_HTML: gen.UI_HTML, DIRECTORY_HTML: gen.DIRECTORY_HTML, STANDALONE_HTML: gen.STANDALONE_HTML };
  for (const [route, { data }] of Object.entries(gen.ASSETS)) first[route] = data;
  for (const [where, code] of Object.entries(first)) {
    assert.ok(!code.includes(MEDIA), `${where} carries the media library`);
    assert.ok(!code.includes(EDITOR), `${where} carries the video editor`);
  }
  // The website's download controls may list the model files. A chat document
  // has no room for that list (about 30 KB in each).
  for (const where of ["UI_HTML", "DIRECTORY_HTML"]) assert.ok(!first[where].includes("onnx_asr/preprocessors"), `${where} carries the video model list`);
  for (const [chunk, code] of Object.entries(gen.CHUNKS)) {
    if (chunk !== name) assert.ok(!code.includes(EDITOR), `${chunk} carries the video editor`);
  }
});

test("the website and the full chat document pin the same editor, and the speech-only document omits it", { skip }, async () => {
  const gen = await load();
  const [name] = editorOf(gen), sha256 = crypto.createHash("sha256").update(gen.CHUNKS[name]).digest("hex");
  assert.equal(name, `/edit-video-local-${sha256.slice(0, 12)}.js`);
  const stubs = Object.entries(gen.CHUNKS).filter(([, code]) => code.includes(`import("${name}")`));
  assert.equal(stubs.length, 1, "one website chunk imports the editor on demand");
  assert.ok(gen.UI_HTML.includes("https://tooldrawer.app" + name) && gen.UI_HTML.includes(sha256), "chat checks the pinned digest");
  // The directory edition offers speech to text only, so it has no way into the editor.
  assert.deepEqual(directoryIds, ["transcribe"]);
  assert.ok(!gen.DIRECTORY_HTML.includes("edit-video-local-") && !gen.DIRECTORY_HTML.includes(sha256), "the speech-only document names the editor");
});

test("opening the Edit Video page does not download the editor", { skip }, async () => {
  const asked = [], fetcher = await workerFetcher();
  await measurePage("/edit-video", (...args) => { asked.push(String(args[0]?.url ?? args[0])); return fetcher(...args); });
  assert.ok(asked.length > 1);
  assert.deepEqual(asked.filter(url => url.includes("edit-video-local")), []);
});

test("the editor borrows app modules from the page instead of carrying its own copies", { skip }, async () => {
  const gen = await load();
  const code = gen.CHUNKS[editorOf(gen)[0]];
  const borrowed = [...code.matchAll(/tdEditVideo\.modules\["([^"]+)"\]/g)].map(m => m[1]);
  // A second metrics.js or controls.js would lose reports and the chat host's save handler.
  for (const file of ["src/ui/metrics.js", "src/tools/controls.js"]) assert.ok(borrowed.includes(file), file);
  assert.ok(!code.includes("/api/events"), "the editor file carries its own reporting client");
  for (const file of borrowed) assert.ok(existsSync(root + file), file);
});

test("each way into the editor is an async function", () => {
  for (const file of ENTRIES) assert.ok([...exportsOf(root, file).values()].some(Boolean), file);
  // Whatever the page calls on the editor must exist there and return a promise.
  let calls = 0;
  for (const file of ["src/tools/studio.js", "src/tools/examples.js"]) {
    for (const [, spec, name] of readFileSync(root + file, "utf8").matchAll(/import\("\.\/(edit-video(?:\/sample)?\.js)"\)\)\.(\w+)\(/g)) {
      assert.equal(exportsOf(root, "src/tools/" + spec).get(name), true, `${file} calls ${name}`);
      calls++;
    }
  }
  assert.ok(calls >= 2, "the page starts the tool and its sample");
});
