import assert from "node:assert/strict";
import test from "node:test";
import { Element } from "./helpers.mjs";

test("Escape from How it works returns to the footer button or the field that opened Actions", async t => {
  class Control extends Element {
    contains(node) { return this.all().includes(node); }
    prepend(node) { this.nodes.unshift(node); node.parent = this; }
    focus() { document.activeElement = this; }
    // Native dialogs save the active element before moving focus inside.
    showModal() {
      this.returnTo = document.activeElement;
      super.showModal();
      document.activeElement = this.querySelector("button");
    }
    escape() {
      if (!this.dispatchEvent(new Event("cancel", { cancelable: true }))) return;
      this.returnTo.focus();
      this.close();
    }
  }

  const body = new Control("body"), bar = new Control("footer"), editor = new Control("textarea");
  bar.innerHTML = '<div class="sb-left"><button>Clear cache</button></div>';
  body.append(editor, bar);
  globalThis.window = {};
  globalThis.document = { body, getElementById: id => id === "standaloneBar" ? bar : null, createElement: tag => new Control(tag) };
  t.after(() => { delete globalThis.document; delete globalThis.window; });

  const { layoutGuide, openHelp } = await import("../src/ui/craft/guide.js");
  layoutGuide("voice", new Control("section"));
  const help = bar.querySelector("button"), dialog = body.querySelector("dialog");
  const draft = "The last shuttle leaves Oak Street at six.";
  editor.value = draft;
  // A click need not focus its button. Actions calls openHelp directly.
  for (const [open, target] of [[() => help.click(), help], [openHelp, editor]]) {
    editor.focus();
    open();
    assert.equal(dialog.open, true);
    dialog.escape();
    assert.equal(dialog.open, false);
    assert.ok(document.activeElement === target, "Expected focus on " + target.tag);
    assert.equal(editor.value, draft);
  }
});
