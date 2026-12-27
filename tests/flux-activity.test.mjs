import assert from "node:assert/strict";
import test from "node:test";
import { fluxActivity } from "../src/ui/flux-activity.js";

function mount(t, dataset = true) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else delete globalThis.document;
  });
  globalThis.document = {
    createElement(tag) {
      const attributes = new Map();
      return {
        tag, attributes, children: [], style: {}, dataset: dataset ? {} : undefined,
        setAttribute(key, value) { attributes.set(key, value); },
        removeAttribute(key) { attributes.delete(key); },
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = nodes; },
      };
    },
  };
  return fluxActivity();
}

test("worker stages reveal a fixed ornament and activity resumes it without advancing", t => {
  const { element, start, update, stop } = mount(t);
  const stage = () => element.attributes.get("data-stage");
  assert.equal(element.hidden, true);
  assert.equal(element.attributes.get("aria-hidden"), "true");
  start(768, 512);
  assert.equal(element.hidden, false);
  const [style, ...layers] = element.children;
  assert.equal(style.tag, "style");
  const motion = /@media \(prefers-reduced-motion:no-preference\) \{[^]*?\n\}/;
  assert.match(style.textContent, motion);
  assert.doesNotMatch(style.textContent.replace(motion, ""), /(?:animation|transition):/);
  assert.match(style.textContent, /:not\(\[data-quiet="true"\]\):not\(\[data-rest\]\)::after/);
  assert.deepEqual([...new Set(layers.map(node => node.className))], ["far", "near", "sun"]);
  for (const layer of layers) {
    assert.equal(layer.tag, "span");
    for (const dot of layer.style.boxShadow.split(",")) {
      const [, x, y] = /^(\d+)px (\d+)px$/.exec(dot);
      assert.ok(+x <= 93 && +y <= 42);
    }
  }
  update({ status: "Checking saved model · 42%" });
  assert.equal(stage(), undefined);
  update({ status: "Download complete. Reading your description…" });
  assert.equal(stage(), "reading");
  update({ status: "Drawing · Step 2 of 4" });
  element.dataset.quiet = "true";
  update({});
  assert.equal(element.dataset.quiet, "true");
  update({ activity: true });
  assert.equal(element.dataset.quiet, undefined);
  assert.equal(stage(), "drawing");
  update({ status: "Finishing image…" });
  assert.equal(stage(), "finishing");
  assert.equal(element.children[1], layers[0]);
  element.dataset.quiet = "true";
  stop();
  update({ status: "Drawing · Step 4 of 4" });
  assert.equal(element.hidden, true);
  assert.equal(element.children.length, 0);
  assert.equal(stage(), undefined);
  assert.equal(element.dataset.quiet, undefined);
});

test("restarting clears the old scene even on the minimal worker harness DOM", t => {
  const { element, start, update, stop } = mount(t, false);
  start(512, 512);
  update({ status: "Finishing image…" });
  start(512, 768);
  assert.equal(element.attributes.has("data-stage"), false);
  assert.equal(element.children.filter(node => node.attributes.has("data-lit")).length, 0);
  update({ activity: true });
  stop();
  stop();
  assert.equal(element.children.length, 0);
});

test("ridges fill only from counts the engine reports", t => {
  const { element, start, update } = mount(t);
  start();
  const lit = name => element.children.filter(node => node.className === name)
    .map(node => node.attributes.get("data-lit") ?? "-").join(" ");
  update({ status: "Reading your description…" });
  assert.equal(lit("far"), "- - - -");
  update({ status: "Reading your description · 9/27" });
  assert.equal(lit("far"), "done - - -");
  for (let i = 0; i < 9; i++) update({ activity: true });
  assert.equal(lit("far"), "done - - -");
  update({ status: "Reading your description · 27/27" });
  update({ status: "Reading your picture…" });
  assert.equal(lit("far"), "done done done done");
  update({ status: "Preparing image…" });
  assert.equal(lit("near"), "- - - -");
  for (const [step, expected] of [
    [1, "now - - -"], [2, "done now - -"], [3, "done done now -"], [4, "done done done now"],
  ]) {
    update({ status: `Drawing · Step ${step} of 4` });
    update({ activity: true });
    assert.equal(lit("near"), expected);
  }
  update({ status: "Finishing image…" });
  assert.equal(lit("near"), "done done done done");
});

test("passes expire without CSS events, including while motion is reduced", t => {
  const { element, start, update, stop } = mount(t);
  const resting = () => element.attributes.has("data-rest");
  start();
  assert.equal(resting(), true);
  update({ status: "Drawing · Step 1 of 4" });
  assert.equal(resting(), false);
  t.mock.timers.tick(3000);
  update({ activity: true });
  t.mock.timers.tick(1000);
  assert.equal(resting(), false);
  update({});
  t.mock.timers.tick(3000);
  assert.equal(resting(), true);
  update({ activity: true });
  assert.equal(resting(), false);
  t.mock.timers.tick(4000);
  assert.equal(resting(), true, "one report earns one pass");
  stop();
  assert.equal(resting(), false);
});

test("model checks cannot keep a previous attempt moving or showing completed work", t => {
  const { element, start, update } = mount(t);
  const lit = () => element.children.filter(node => node.attributes.has("data-lit")).length;
  start();
  update({ status: "Checking saved model · 42%" });
  assert.ok(element.attributes.has("data-rest"));
  update({ status: "Download complete. Reading your description…" });
  assert.ok(!element.attributes.has("data-rest"));
  update({ status: "Finishing image…" });
  assert.equal(lit(), 8);
  // A memory retry can re-enter prepare() on the same worker.
  update({ status: "Verifying saved model…" });
  assert.ok(element.attributes.has("data-rest"));
  assert.ok(!element.attributes.has("data-stage"));
  assert.equal(lit(), 0);
  update({ status: "Reading your description…" });
  update({ status: "Drawing · Step 3 of 4" });
  assert.equal(lit(), 7);
  update({ status: "Reading your description…" });
  assert.equal(lit(), 0);
});

test("stopping the scene clears pending timers across an immediate restart", t => {
  const { element, start, update, stop } = mount(t);
  for (const phase of ["Drawing · Step 1 of 4", "Finishing image…", "Preparing image…"]) {
    start();
    update({ status: phase });
    t.mock.timers.tick(3000);
    stop();
    assert.ok(element.hidden);
    assert.equal(element.children.length, 0);
    start();
    update({ status: "Reading your description…" });
    t.mock.timers.tick(1000);
    assert.ok(!element.attributes.has("data-rest"));
    t.mock.timers.tick(3000);
    assert.ok(element.attributes.has("data-rest"));
    stop();
    t.mock.timers.tick(30000);
    assert.ok(!element.attributes.has("data-rest"));
  }
});
