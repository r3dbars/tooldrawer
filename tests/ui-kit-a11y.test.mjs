import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatTime } from "../src/ui/components/clock.js";
import { soundButton, soundSwitch } from "../src/ui/components/header.js";
import { ariaKeys } from "../src/ui/craft/shortcuts.js";
import { navigation } from "../src/worker/showcase.js";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("one media clock formats minutes and seconds", () => {
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(7.9), "0:07");
  assert.equal(formatTime(65), "1:05");
  assert.equal(formatTime(4320), "72:00");
  assert.equal(formatTime(-3), "0:00");
  assert.equal(formatTime(NaN), "0:00");
  for (const file of ["src/tools/transport.js", "src/ui/tab-audio.js", "src/ui/atelier/home.client.js", "src/ui/components/review.js"]) {
    assert.match(read(file), /components\/clock\.js|"\.\/clock\.js"/, file);
    assert.doesNotMatch(read(file), /padStart\(2, "0"\)/, file + " has its own clock");
  }
});

test("every page builds the sound button from the kit", () => {
  assert.equal(soundSwitch, `<button type="button" id="sound" aria-pressed="false" aria-label="Sound effects"><span>Sound effects</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3z" fill="currentColor"/>
<path class="waves" d="M15 9q3 3 0 6m3-9q6 6 0 12"/><path class="mute" d="m16 10 5 5m0-5-5 5"/></svg></button>`);
  assert.ok(navigation.includes(soundButton({ title: "Turn on sound effects" })));
  assert.match(soundButton({ className: "td-sound" }), /^<button type="button" id="sound" class="td-sound" aria-pressed="false"/);
  assert.match(read("src/ui/craft/feedback.js"), /soundButton\(\{ className: "td-sound" \}\)/);
  assert.doesNotMatch(read("src/ui/craft/feedback.js"), /<svg/);
  // Each stylesheet hides the waves when off and the cross when on.
  assert.match(read("src/ui/minimal.css"), /#sound\[aria-pressed=false\] \.waves,#sound\[aria-pressed=true\] \.mute\{display:none\}/);
  assert.match(read("src/ui/craft/common.css"), /\.td-sound\[aria-pressed="true"\] \.mute,\n\.td-sound\[aria-pressed="false"\] \.waves/);
});

test("command menu names each shortcut the label hides", () => {
  assert.equal(ariaKeys("⌘ K"), "Meta+K");
  assert.equal(ariaKeys("Ctrl K"), "Control+K");
  assert.equal(ariaKeys("Space"), "Space");
  assert.match(read("src/ui/craft/commands.js"), /aria-keyshortcuts", ariaKeys\(keys\)/);
});

test("the recording timer does not announce every second", () => {
  assert.match(read("src/ui/tab-audio.js"), /<span role="timer" aria-live="off"><\/span>/);
});

test("removed outlines keep a visible keyboard focus", () => {
  assert.match(read("src/ui/atelier/privacy.css"), /#usage-choice:focus-visible \{\n  outline: 2px solid var\(--pv-fg\);/);
  assert.match(read("src/ui/atelier/home.css"), /\.findbar:has\(input:focus-visible\) \{\n  border-bottom-color: var\(--mid\);/);
  const template = read("src/ui/template.html");
  assert.match(template, /:focus\{outline:none\}\n:focus-visible\{outline:2px solid/);
  assert.match(template, /\.editor:focus-visible[^{]*\{outline:2px solid/);
  assert.match(template, /\.dr-search:focus-within\{\n  box-shadow:var\(--inset\),inset 0 0 0 1\.5px var\(--purple\);/);
  assert.match(read("src/ui/craft/commands.css"), /#td-commands \.td-filter:focus-within \{\n  border-color: var\(--td-gold\);/);
});

test("Esc keys in search and actions reach a 44px target", () => {
  assert.match(read("src/ui/craft/search.css"), /#find \.findbar button::after \{\n  content: "";\n  position: absolute;\n  inset: -9px -4px;/);
  assert.match(read("src/ui/craft/commands.css"), /\.td-filter button::after \{\n  content: "";\n  position: absolute;\n  inset: -12px -6px;/);
});

test("connection dialog escapes the command id it copies", () => {
  assert.match(read("src/ui/add-modal.js"), /data-copy="\$\{escapeHtml\(c\.id\)\}"/);
});

test("closing the setup sheet clears an older close timer first", () => {
  assert.match(read("src/ui/home.js"), /function closeModal\(\) \{\n(?:\s*\/\/.*\n)*\s*clearTimeout\(closeTimer\);\n\s*if \(!modal \|\| modal\.hidden\) return;/);
});

test("the handoff sweep survives a blocked database list", async () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  let opened = false;
  globalThis.indexedDB = {
    databases: () => Promise.reject(new DOMException("blocked", "SecurityError")),
    open() { opened = true; throw new Error("should not open"); },
  };
  try {
    const { takeAudio } = await import("../src/ui/handoff.js");
    assert.equal(await takeAudio(), undefined);
    assert.equal(opened, false);
  } finally {
    if (had) Object.defineProperty(globalThis, "indexedDB", had);
    else delete globalThis.indexedDB;
  }
});
