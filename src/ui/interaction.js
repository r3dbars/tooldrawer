import { CONTROL_SET } from "../telemetry/controls/index.js";

export function install({ metric, reporting, control }) {
  // Count fixed actions only. Never inspect text, key presses, filenames, links or field values.
  const doc = globalThis.document;
  const edits = new WeakSet();
  const interaction = (action, data) => metric("interaction", action, data);
  if (doc?.addEventListener) {
    doc.addEventListener("change", e => {
      if (!reporting() || !e.isTrusted) return;
      const el = e.target;
      // Capture runs before the opt-out handler. Do not flush a batch with the opt-out itself.
      if (el.matches?.("#basic-choice,#usage-choice,.td-panel-metrics")) return;
      if (el.type === "file" && el.files?.length)
        interaction("file_picked", {files:Math.min(1000, el.files.length)});
      else if (el.matches?.("select,input[type=checkbox],input[type=radio],input[type=range]"))
        interaction("option_changed");
      else if (edits.has(el)) edits.delete(el);
    }, true);
    doc.addEventListener("input", e => {
      if (!reporting() || !e.isTrusted || edits.has(e.target) ||
          !e.target.matches?.("textarea,[contenteditable=true],input[type=text],input[type=search]")) return;
      edits.add(e.target);
      interaction("edited");
    }, true);
    doc.addEventListener("click", e => {
      if (!reporting() || !e.isTrusted) return;
      const el = e.target.closest?.("a,button,[role=button]");
      if (!el || el.closest?.("#td-panel-diagnostics")) return;
      interaction(el.tagName === "A" ? "link" : "button");
      // Named controls only: a developer label from data-td-control or the id.
      try {
        const id = [el.closest("[data-td-control]")?.dataset.tdControl, el.id].find(v => CONTROL_SET.has(v));
        if (id) control?.(id);
      } catch {}
    }, true);
    doc.addEventListener("toggle", e => {
      if (reporting() && e.target.tagName === "DETAILS") interaction(e.target.open ? "expanded" : "collapsed");
    }, true);
    doc.addEventListener("paste", e => { if (reporting() && e.isTrusted) interaction("paste"); }, true);
    doc.addEventListener("drop", e => {
      if (reporting() && e.isTrusted && e.dataTransfer?.files.length)
        interaction("file_dropped", {files:Math.min(1000,e.dataTransfer.files.length)});
    }, true);
    for (const action of ["online","offline"]) window.addEventListener(action, () => metric("lifecycle",action));
    window.addEventListener("pageshow", e => { if (e.persisted) metric("lifecycle","restored"); });
  }
}
