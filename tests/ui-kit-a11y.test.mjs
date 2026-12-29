import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatTime } from "../src/ui/components/clock.js";
import { formatTenths } from "../src/ui/components/clip-clock.js";
import { soundButton, soundSwitch } from "../src/ui/components/header.js";
import { ariaKeys } from "../src/ui/craft/shortcuts.js";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("one media clock formats minutes and seconds", () => {
  assert.equal(formatTime(0), "0:00");
  assert.equal(formatTime(7.9), "0:07");
  assert.equal(formatTime(65), "1:05");
  assert.equal(formatTime(4320), "72:00");
  assert.equal(formatTime(-3), "0:00");
  assert.equal(formatTime(NaN), "0:00");
  for (const [sec, text] of [[0, "0:00.0"], [18.925708, "0:18.9"], [59.999, "0:59.9"], [60, "1:00.0"], [0.1 + 0.2, "0:00.3"], [1799.96, "29:59.9"], [-3, "0:00.0"], [NaN, "0:00.0"]])
    assert.equal(formatTenths(sec), text);
  // A player beside it shows the same second.
  for (let sec = 0; sec < 130; sec += 0.037) assert.ok(formatTenths(sec).startsWith(formatTime(sec) + "."), String(sec));
  for (const file of ["src/tools/transport.js", "src/ui/components/review.js"]) {
    assert.match(read(file), /components\/clock\.js|"\.\/clock\.js"/, file);
    assert.doesNotMatch(read(file), /padStart\(2, "0"\)/, file + " has its own clock");
  }
});

test("every page builds the sound button from the kit", () => {
  assert.equal(soundSwitch, `<button type="button" id="sound" aria-pressed="false" aria-label="Sound effects"><span>Sound effects</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3z" fill="currentColor"/>
<path class="waves" d="M15 9q3 3 0 6m3-9q6 6 0 12"/><path class="mute" d="m16 10 5 5m0-5-5 5"/></svg></button>`);
  assert.match(soundButton({ className: "td-sound" }), /^<button type="button" id="sound" class="td-sound" aria-pressed="false"/);
  assert.match(read("src/ui/craft/feedback.js"), /soundButton\(\{ className: "td-sound" \}\)/);
  assert.doesNotMatch(read("src/ui/craft/feedback.js"), /<svg/);
  // The stylesheet hides the waves when off and the cross when on.
  assert.match(read("src/ui/craft/common.css"), /\.td-sound\[aria-pressed="true"\] \.mute,\n\.td-sound\[aria-pressed="false"\] \.waves/);
});

test("command menu names each shortcut the label hides", () => {
  assert.equal(ariaKeys("⌘ K"), "Meta+K");
  assert.equal(ariaKeys("Ctrl K"), "Control+K");
  assert.equal(ariaKeys("Space"), "Space");
  assert.match(read("src/ui/craft/commands.js"), /aria-keyshortcuts", ariaKeys\(keys\)/);
});

test("removed outlines keep a visible keyboard focus", () => {
  assert.match(read("src/ui/atelier/privacy.css"), /label:has\(> :is\(#basic-choice, #usage-choice\):focus-visible\) \{\n  outline: 2px solid var\(--pale\);/);
  const template = read("src/ui/template.html");
  assert.match(template, /:focus\{outline:none\}\n:focus-visible\{outline:2px solid/);
  assert.match(template, /\.editor:focus-visible[^{]*\{outline:2px solid/);
  assert.match(read("src/ui/drawer.css"), /\.dr-search:focus-within\{\n  box-shadow:var\(--inset\),inset 0 0 0 1\.5px var\(--purple\);/);
  assert.match(read("src/ui/craft/commands.css"), /#td-commands \.td-filter:focus-within \{\n  border-color: var\(--td-accent\);/);
});

test("the craft colors equal the theme colors they repeat", () => {
  const value = (file, name) => read(file).match(new RegExp(name + ": (.+?);"))[1];
  // --td-paper is not one of them: on a dark device it is a shade lighter than --card.
  for (const [craft, theme] of [["--td-ink", "--text"], ["--td-quiet", "--mute"], ["--td-line", "--line"],
    ["--td-soft", "--card-2"], ["--td-ring", "--drawer-focus"], ["--td-radius", "--control-radius"]])
    assert.equal(value("src/ui/craft/tokens.css", craft), value("src/ui/atelier/apps.css", theme),
      `Give ${craft} in craft/tokens.css the value of ${theme} in atelier/apps.css, or the other way around.`);
});

test("the Esc key in actions reaches a 44px target", () => {
  assert.match(read("src/ui/craft/commands.css"), /\.td-filter button::after \{\n  content: "";\n  position: absolute;\n  inset: -12px -6px;/);
});

test("connection dialog escapes the command id it copies", () => {
  assert.match(read("src/ui/add-modal.js"), /data-copy="\$\{escapeHtml\(c\.id\)\}"/);
});

