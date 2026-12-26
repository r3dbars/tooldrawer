import test from "node:test";
import assert from "node:assert/strict";
import { onDiagnostic } from "../src/ui/metrics.js";
import { setHostSave } from "../src/tools/controls.js";
import { note, openPanel } from "./transcribe-harness.mjs";
import { flush } from "./voice-harness.mjs";

// Hold the browser's answer while the person uses the rest of the panel.
async function exportPanel(t, options) {
  const panel = openPanel(t, options), { $, drop } = panel;
  const writes = [], selection = [];
  navigator.clipboard = { writeText(text) {
    const request = Promise.withResolvers();
    writes.push({ text, ...request });
    return request.promise;
  } };
  document.execCommand = () => false;
  const output = $("#tx-output");
  output.focus = () => { document.activeElement = output; };
  window.getSelection = () => ({ selectAllChildren(node) {
    selection.push({ text: node.textContent, focused: document.activeElement === node });
  } });
  await drop(note());
  assert.equal(output.textContent, panel.heard);
  return Object.assign(panel, { writes, selection, copy: $("#tx-copyBtn"), txt: $("#tx-txtBtn") });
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

test("a late Copy failure cannot interrupt editing or select text after disposal", async t => {
  const { $, tool, copy, writes, selection } = await exportPanel(t);
  copy.click();
  $("#tx-edit").click();
  $("#tx-editor").value = "The harbor opens at ten.";
  writes[0].reject(new Error("Blocked"));
  await flush();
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
  assert.deepEqual(selection, []);
});

test("Retry and Cancel restore the transcript without letting an earlier Copy finish the new attempt", async t => {
  const panel = await exportPanel(t, { site: true });
  const { $, copy, writes, selection, drop } = panel;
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
