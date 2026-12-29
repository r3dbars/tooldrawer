// Static templates only. Insert file names, transcripts and other user data with textContent.
export const glyph = (path, cls = "i-idle") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;

const escapeLabel = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
export const check = glyph("m4 12 5 5L20 6", "i-done");
export const download = glyph("M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4");
export const copy = glyph("M11 9h8q2 0 2 2v8q0 2-2 2h-8q-2 0-2-2v-8q0-2 2-2ZM5 15q-2 0-2-2V5q0-2 2-2h8q2 0 2 2");

function feedback(icon, label, done) {
  return `${icon}${check}<span class="l-idle">${escapeLabel(label)}</span><span class="l-done">${done}</span>`;
}

// The native button owns the hit area. Only its cap moves.
function key(role, id, cls, content, attrs = "", capId = "") {
  return `<button type="button" data-key="${role}" id="${id}" class="${cls}" ${attrs}><span class="cap"${capId ? ` id="${capId}"` : ""}>${content}</span></button>`;
}

// For application-defined labels, e.g. Clean audio. Callers attach the action.
export function actionKey(label, { primary = false } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.key = primary ? "primary" : "secondary";
  const cap = document.createElement("span");
  cap.className = "cap";
  cap.textContent = label;
  button.append(cap);
  return button;
}

export function playbackKeys(prefix) {
  const play = `<svg class="i-play" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6.5 5.6a1.6 1.6 0 0 1 2.4-1.4l11 6.4a1.6 1.6 0 0 1 0 2.8l-11 6.4a1.6 1.6 0 0 1-2.4-1.4z"/></svg>
    <svg class="i-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 6.5v11m8-11v11" stroke="currentColor" stroke-width="4.5" stroke-linecap="round"/></svg>
    <svg class="i-spin" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="34 20"/></svg>`;
  return `<section class="transport td-keys" aria-label="Playback">
    ${key("play", prefix+"-playBtn", "play", play, 'aria-label="Play" title="Play or pause (Space)"')}
    ${key("speed", prefix+"-speed", "speed", "1×", 'aria-label="Playback speed: 1×" value="1"')}
    ${key("save", prefix+"-wavBtn", "act wav", feedback(download, "Save", "Saved"), 'aria-label="Save WAV"')}
  </section>`;
}

export function inputKeys(prefix, label) {
  return `<div class="transport td-keys tx-actions">
    ${key("file", prefix+"-pickBtn", "tx-key", glyph("M2 7V5h7l2 2h11v12H2z")+escapeLabel(label), `aria-describedby="${prefix}-formats"`, prefix+"-browse")}
    ${key("record", prefix+"-recBtn", "tx-key", '<i></i><span class="start">Record</span><span class="stop">Stop</span>', 'aria-label="Start recording"')}
  </div>`;
}

export function textExports(prefix, label = "Save TXT", { share = false, compact = false } = {}) {
  return `<div class="tx-deck-acts${compact ? "" : " td-exports"}">
    <button type="button" class="act td-copy" id="${prefix}-copyBtn">${feedback(copy, "Copy", "Copied")}</button>
    <button type="button" class="act td-download" id="${prefix}-txtBtn" title="Save transcript as a .txt file">${feedback(download, label, "Saved")}</button>
    ${share ? sendText(prefix) : ""}
  </div>`;
}

function sendText(prefix) {
  return `<button type="button" class="act" id="${prefix}-sendBtn" title="Send transcript text to chat" hidden>
    ${feedback(glyph("M3 6q0-2 2-2h14q2 0 2 2v9q0 2-2 2h-8l-5 4v-4H5q-2 0-2-2zM12 14V7m-3 3 3-3 3 3"), "Send to chat", "Sent")}
  </button>`;
}

// A fixed-height chat panel may clip the alert below the send button.
// Don't bring a background panel back into view after a delayed reply.
export function revealSendError(alert) {
  if (!document.hasFocus() || !alert.getClientRects().length) return;
  const { top, bottom } = alert.getBoundingClientRect();
  if (top < 0 || bottom > innerHeight) alert.scrollIntoView({ block: "nearest" });
}

export function flashDone(btn, status) {
  clearTimeout(btn._t);
  btn.classList.remove("done");
  void btn.offsetWidth;
  btn.classList.add("done");
  const message = btn.querySelector(".l-done")?.textContent;
  if (status && message) status.textContent = message;
  btn._t = setTimeout(() => {
    btn.classList.remove("done");
    if (status && status.textContent === message) status.textContent = "";
  }, 1800);
}

export function progressTrack(prefix, visible = false) {
  return `<div class="deck-prog${visible ? " show" : ""}" id="${prefix}-prog"><i id="${prefix}-progFill"></i></div>`;
}

export function setProgressFill(fill, percent, readout) {
  const value = Math.max(0, Math.min(100, percent));
  fill.style.width = value.toFixed(1) + "%";
  if (readout) {
    readout.hidden = !value;
    readout.textContent = Math.round(value) + "%";
    readout.setAttribute("aria-valuenow", Math.round(value));
  }
}

export function progressPanel(prefix) {
  return `<div class="tx-status-deck" id="${prefix}-progDeck" hidden>
    <span id="${prefix}-progLabel"></span>
    <span id="${prefix}-progPct" role="progressbar" aria-labelledby="${prefix}-progLabel"></span>
    <button type="button" class="ghost" id="${prefix}-cancel">Cancel</button>
    ${progressTrack(prefix, true)}
  </div>`;
}

export function recovery(prefix, message, retry) {
  return `<div class="td-recovery" id="${prefix}-recovery" hidden>
    <span>${escapeLabel(message)}</span>
    <button class="hw-btn" type="button" id="${prefix}-retry">${escapeLabel(retry)}</button>
    <button class="ghost" type="button" id="${prefix}-discard">Discard</button>
  </div>`;
}
