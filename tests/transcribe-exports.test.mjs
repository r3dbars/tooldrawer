import test from "node:test";
import assert from "node:assert/strict";
import { deferredClipboard } from "./deferred-clipboard.mjs";
import { onDiagnostic } from "../src/ui/metrics.js";
import { setHostSave } from "../src/tools/controls.js";
import { note, openPanel } from "./transcribe-harness.mjs";
import { flush } from "./voice-harness.mjs";

// Hold the browser's answer while the person uses the rest of the panel.
async function exportPanel(t, options) {
  const panel = openPanel(t, options), { $, drop } = panel;
  const { writes, fallbacks } = deferredClipboard();
  const selection = [];
  const output = $("#tx-output");
  output.focus = () => { document.activeElement = output; };
  window.getSelection = () => ({ selectAllChildren(node) {
    selection.push({ text: node.textContent, focused: document.activeElement === node });
  } });
  await drop(note());
  assert.equal(output.textContent, panel.heard);
  return Object.assign(panel, { writes, fallbacks, selection, copy: $("#tx-copyBtn"), txt: $("#tx-txtBtn") });
}

test("Copy accepts one tap while pending and selects the focused transcript for keyboard copy on rejection", async t => {
  const { $, copy, writes, selection, heard } = await exportPanel(t, { site: true });
  const outcomes = [];
  t.after(onDiagnostic(({ event, action }) => {
    if (event === "action_taken") outcomes.push(action);
  }));
  document.activeElement = copy;
  copy.click();
  copy.click();
  assert.deepEqual(writes.map(w => w.text), [heard]);
  assert.equal(copy.disabled, true);
  writes[0].reject(new Error("Blocked"));
  await flush();
  assert.deepEqual(selection, [{ text: heard, focused: true }]);
  assert.match($("#tx-err").textContent, /Clipboard blocked/);
  assert.equal(copy.disabled, false);
  copy.click();
  writes[1].resolve();
  await flush();
  assert.equal(copy.classList.contains("done"), true);
  assert.deepEqual(outcomes, ["copy_failed", "copied"]);
  assert.equal($("#tx-err").hidden, true);
});

test("a delayed Copy refusal leaves a newer selection in the corrected transcript alone", async t => {
  const { $, copy, writes, fallbacks, selection } = await exportPanel(t, { site: true });
  const output = $("#tx-output"), picked = window.getSelection();
  window.getSelection = () => picked;
  $("#tx-edit").click();
  $("#tx-editor").value = "Maple Market opens at noon.";
  $("#tx-edit").click();
  const select = word => {
    const at = output.textContent.indexOf(word);
    Object.assign(picked, { isCollapsed: false, anchorNode: output, anchorOffset: at,
      focusNode: output, focusOffset: at + word.length });
  };
  select("Market");
  document.activeElement = copy;
  copy.click();
  assert.equal(writes[0].text, "Maple Market opens at noon.");
  document.activeElement = document.body;
  select("noon");
  writes[0].reject(new Error("Blocked"));
  await flush();
  assert.deepEqual(fallbacks, []);
  assert.deepEqual(selection, []);
  assert.ok(document.activeElement === document.body);
  assert.equal(copy.disabled, false);

  // With no further change, an explicit retry still offers the full transcript.
  copy.click();
  writes[1].reject(new Error("Blocked"));
  await flush();
  assert.deepEqual(fallbacks, [output.textContent]);
  assert.deepEqual(selection, [{ text: output.textContent, focused: true }]);
});

test("a late Copy failure cannot interrupt editing or select text after disposal", async t => {
  const { $, tool, copy, writes, fallbacks, selection } = await exportPanel(t);
  copy.click();
  $("#tx-edit").click();
  $("#tx-editor").value = "The harbor opens at ten.";
  writes[0].reject(new Error("Blocked"));
  await flush();
  assert.deepEqual(fallbacks, []);
  assert.deepEqual(selection, []);
  assert.equal($("#tx-err").hidden, true);
  assert.equal(copy.disabled, true);
  $("#tx-edit").click();
  assert.equal(copy.disabled, false);
  copy.click();
  assert.equal(writes[1].text, $("#tx-output").textContent);
  tool.dispose();
  writes[1].reject(new Error("Blocked"));
  await flush();
  assert.deepEqual(fallbacks, []);
  assert.deepEqual(selection, []);
});

test("in chat a failed replacement keeps Retry and its explanation above the old transcript", async t => {
  const panel = await exportPanel(t);
  const { $, drop, heard } = panel;
  const result = $("#tx-result"), error = $("#tx-err"), retry = $("#tx-recovery"), trouble = error.parentNode;
  panel.failure = "Model stopped";
  await drop(note());
  assert.equal($("#tx-output").textContent, heard);
  assert.equal(retry.hidden, false);
  assert.ok(error.nextElementSibling === retry);
  assert.ok(trouble.nextElementSibling === result);
  panel.failure = null;
  panel.heard = "The blue train leaves at noon.";
  await drop(note());
  assert.equal($("#tx-output").textContent, panel.heard);
  assert.equal(error.hidden, true);
  assert.equal(retry.hidden, true);
  assert.ok(result.nextElementSibling === trouble, "Send errors belong next to the result again");
});

test("Retry and Cancel restore the transcript without letting an earlier Copy finish the new attempt", async t => {
  const panel = await exportPanel(t, { site: true });
  const { $, copy, writes, fallbacks, selection, drop } = panel;
  panel.failure = "Model stopped";
  await drop(note());
  assert.equal($("#tx-recovery").hidden, false);
  copy.click();
  $("#tx-retry").click();
  assert.equal($("#tx-result").hidden, true);
  $("#tx-cancel").click();
  assert.equal($("#tx-result").hidden, false);
  assert.equal(copy.disabled, false);
  copy.click();
  writes[0].reject(new Error("Blocked"));
  await flush();
  assert.deepEqual(fallbacks, []);
  assert.deepEqual(selection, []);
  assert.equal($("#tx-err").hidden, true);
  assert.equal(copy.disabled, true);
  writes[1].resolve();
  await flush();
  assert.equal(copy.disabled, false);
  assert.equal(copy.classList.contains("done"), true);
});

test("TXT starts one save, and a late refusal leaves the replacement transcript alone", async t => {
  const { $, txt, heard, drop } = await exportPanel(t);
  const pending = Promise.withResolvers(), files = [];
  setHostSave(blob => { files.push(blob); return pending.promise; });
  txt.click();
  txt.click();
  assert.equal(files.length, 1);
  assert.equal(await files[0].text(), heard + "\n");
  assert.equal(txt.disabled, true);
  await drop(note());
  assert.equal(txt.disabled, false);
  pending.reject(new Error("Blocked"));
  await flush();
  assert.equal($("#tx-err").hidden, true);
  assert.equal(txt.classList.contains("done"), false);
  setHostSave(async () => false);
  txt.click();
  await flush();
  assert.equal(txt.disabled, false);
  assert.equal(txt.classList.contains("done"), false);
  setHostSave(async () => true);
  txt.click();
  await flush();
  assert.equal(txt.classList.contains("done"), true);
});

test("a successful TXT retry clears the blocked download notice", async t => {
  const { $, txt, heard } = await exportPanel(t);
  setHostSave(async () => { throw new Error("Blocked"); });
  txt.click();
  await flush();
  assert.match($("#tx-err").textContent, /Saving is blocked/);
  let saved;
  setHostSave(async blob => { saved = await blob.text(); return true; });
  txt.click();
  await flush();
  assert.equal(saved, heard + "\n");
  assert.equal(txt.classList.contains("done"), true);
  assert.equal($("#tx-err").hidden, true);
});

test("a late Copy or TXT reply respects the next control and a background chat panel", async t => {
  const { txt, copy, writes, fallbacks, selection } = await exportPanel(t);
  txt.focus = () => { if (!txt.disabled) document.activeElement = txt; };
  for (const [foreground, active, expected] of [
    [true, document.body, txt],
    [true, copy, copy],
    [false, document.body, document.body],
  ]) {
    const answer = Promise.withResolvers();
    setHostSave(() => answer.promise);
    txt.focus();
    txt.click();
    assert.equal(txt.disabled, true);
    // Disabling a focused button blurs it. The person can then move on.
    document.activeElement = active;
    document.hasFocus = () => foreground;
    answer.resolve(false);
    await flush();
    assert.equal(txt.disabled, false);
    assert.ok(document.activeElement === expected, "a refused save must not lose or steal focus");
  }
  for (const [foreground, active] of [[true, txt], [false, document.body]]) {
    document.hasFocus = () => true;
    document.activeElement = copy;
    copy.click();
    document.activeElement = active;
    document.hasFocus = () => foreground;
    writes.at(-1).reject(new Error("Clipboard unavailable"));
    await flush();
    assert.deepEqual(fallbacks, [], "the temporary copy field would take focus");
    assert.deepEqual(selection, []);
    assert.equal(document.activeElement, active);
  }
  // A frame that never reports focus still gets the fallback it had on the press.
  document.hasFocus = () => false;
  document.activeElement = document.body;
  copy.click();
  writes.at(-1).reject(new Error("Clipboard unavailable"));
  await flush();
  assert.deepEqual(fallbacks, [writes.at(-1).text]);
  assert.equal(selection.length, 1);
});

test("Send can finish independently and leaving the panel silences a late Copy success", async t => {
  const sent = Promise.withResolvers();
  const { $, tool, copy, writes } = await exportPanel(t, { host: { isConnected: () => true, onSendToHost: () => sent.promise } });
  copy.click();
  const send = $("#tx-sendBtn");
  send.click();
  assert.equal(send.disabled, true);
  sent.resolve(true);
  await flush();
  assert.equal(send.disabled, false);
  assert.equal(copy.disabled, true);
  tool.onDeactivate();
  writes[0].resolve();
  await flush();
  assert.equal(copy.classList.contains("done"), false);
  assert.equal($("#tx-status").textContent, "");
  assert.equal(copy.disabled, false);
});

test("Copy, Save TXT and Send give every timed part in order, lit or not", async t => {
  const sent = [], saved = [];
  const { $, copy, txt, writes } = await exportPanel(t, { host: { isConnected: () => true, onSendToHost: async message => { sent.push(message); return true; } } });
  t.after(() => setHostSave(undefined));
  setHostSave(async blob => { saved.push(await blob.text()); return true; });
  const words = "[00:00] One.\n\n[00:24] Two.\n\n[01:10] Three.";
  $("#tx-edit").click();
  $("#tx-editor").value = words;
  $("#tx-edit").click();
  // The middle part is being spoken.
  const audio = Object.assign($("#tx-original"), { readyState: 4, currentTime: 30, ended: false });
  audio.dispatchEvent({ type: "timeupdate" });
  assert.equal($("#tx-output").children.filter(part => part.classList.contains("tx-lit")).length, 1);
  copy.click();
  writes[0].resolve();
  await flush();
  txt.click();
  await flush();
  $("#tx-sendBtn").click();
  await flush();
  assert.equal($("#tx-output").textContent, words);
  assert.deepEqual(writes.map(w => w.text), [words]);
  assert.deepEqual(saved, [words + "\n"]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].structured.transcript, words);
  assert.equal(sent[0].summary, "Local transcript from ToolDrawer:\n\n" + words);
});
