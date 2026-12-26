import assert from "node:assert/strict";
import test from "node:test";
import { fluxActivity } from "../src/ui/flux-activity.js";

function mount(t, dataset = true) {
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
  assert.match(style.textContent, /prefers-reduced-motion:no-preference/);
  assert.match(style.textContent, /:not\(\[data-quiet="true"\]\)::after/);
  assert.deepEqual(layers.map(node => node.className), ["far", "near", "sun"]);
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
  assert.equal(element.children.length, 4);
  update({ activity: true });
  stop();
  stop();
  assert.equal(element.children.length, 0);
});
