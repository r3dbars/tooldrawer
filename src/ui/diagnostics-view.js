// Minimal local diagnostics log viewer. Reads the in-memory log kept by
// metrics.js. Nothing here is stored or sent; Copy puts the text on the
// clipboard only when someone taps it.

const SHOWN = 50;

export function formatEntry(e) {
  const fields = Object.entries(e.fields || {}).map(([k, v]) => k + "=" + v).join(" ");
  return (e.t / 1000).toFixed(1).padStart(7) + "s " + (e.sent ? "sent " : "local") + " " + e.event + " " + e.action + (fields ? " " + fields : "");
}

export function formatSummary(s) {
  return Object.entries(s || {}).filter(([, v]) => v !== undefined).map(([k, v]) => k + ": " + v).join("\n");
}

export function mountDiagnostics(container, { diagnosticLog, onDiagnostic, diagnosticSummary }) {
  const note = document.createElement("p");
  note.textContent = "Kept on this device only. Copy it to share with support.";
  const pre = document.createElement("pre");
  pre.className = "td-diagnostics-text";
  pre.style.cssText = "max-height:16rem;overflow:auto;white-space:pre-wrap;font-size:12px";
  const copy = document.createElement("button");
  copy.type = "button";
  copy.textContent = "Copy log";
  const text = () => formatSummary(diagnosticSummary()) + "\n\n" + diagnosticLog().slice(-SHOWN).map(formatEntry).join("\n");
  let pending;
  const render = () => {
    pending = undefined;
    pre.textContent = text();
  };
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text());
      copy.textContent = "Copied";
    } catch {
      // Fall back to a selection the person can copy themselves.
      getSelection()?.selectAllChildren(pre);
      copy.textContent = "Select and copy";
    }
    setTimeout(() => { copy.textContent = "Copy log"; }, 1600);
  };
  container.replaceChildren(note, pre, copy);
  render();
  const stop = onDiagnostic(() => { pending ??= setTimeout(render, 250); });
  return () => { stop(); clearTimeout(pending); };
}
