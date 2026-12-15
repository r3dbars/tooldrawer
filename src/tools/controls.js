import { outcome } from "../ui/metrics.js";
import { directoryBuild } from "../edition.js";
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
export function button(label, fn, primary = false) {
  const node = el("button", primary ? "studio-btn primary" : "studio-btn", label);
  node.type = "button";
  node.onclick = fn;
  return node;
}
export function line(...children) {
  const node = el("div", "rail");
  node.append(...children);
  return node;
}

const HOLD_EVENTS = ["touchstart", "touchend", "touchcancel", "wheel", "keydown", "focusin", "pointerdown"];
const PASSIVE = { passive: true };

// Keep the current word in view during playback, but never fight a reader's
// swipe, including the momentum after they lift their finger.
export function followWords(scroller) {
  let resume = 0, touching = false, following = null, lastInView = null;
  function hold(event) {
    if (event.touches) touching = event.touches.length > 0;
    following = lastInView = null;
    resume = performance.now() + 2500;
  }
  for (const event of HOLD_EVENTS) scroller.addEventListener(event, hold, PASSIVE);
  scroller.addEventListener("scroll", event => {
    lastInView = null;
    // Assistive navigation and scrollbar drags can start with a bare scroll.
    // Ignore only the scroll that this player just requested.
    if (following !== null && Math.abs(scroller.scrollTop - following) < 1) following = null;
    else hold(event);
  }, PASSIVE);
  if (scroller?.nodeType === 1 && typeof ResizeObserver < "u")
    new ResizeObserver(() => { lastInView = null; }).observe(scroller);
  return word => {
    if (!word || touching || word === lastInView) return;
    if (resume) {
      if (performance.now() < resume) return;
      resume = 0;
    }
    const sh = scroller.scrollHeight, ch = scroller.clientHeight;
    if (sh <= ch) return;
    const box = scroller.getBoundingClientRect(), rect = word.getBoundingClientRect();
    if (rect.top < box.top || rect.bottom > box.bottom) {
      const cur = scroller.scrollTop;
      const next = Math.max(0, Math.min(cur + rect.top - box.top - ch / 3, sh - ch));
      following = next !== cur ? (scroller.scrollTop = next) : null;
    } else lastInView = word;
  };
}

export function select(label, options) {
  const node = el("select", "studio-btn");
  node.setAttribute("aria-label", label);
  for (let [value, text] of Object.entries(options)) node.add(new Option(text, value));
  return node;
}
export function editor(text, label) {
  const area = el("textarea", "paper");
  area.value = text;
  area.placeholder = label;
  area.setAttribute("aria-label", label);
  area.spellcheck = false;
  return area;
}
let hostSave, noticeTimer;
export function setHostSave(fn) {
  hostSave = fn;
}
// File tools share a status message. Voice and Transcribe confirm on the button.
function showSave(ok) {
  if (ok && document.querySelector("main:not([hidden]) > .studio:not([hidden])")) {
    const notice = document.getElementById("saveNotice");
    clearTimeout(noticeTimer);
    notice.textContent = hostSave ? "Saved" : "Download started";
    noticeTimer = setTimeout(() => notice.textContent = "", 2000);
  }
  return ok;
}
export function save(blob, name) {
  const report = outcome("export");
  const kind = blob.type.split("/")[0];
  const info = {
    format: ["audio", "video", "image", "text", "application"].includes(kind) ? kind : "other",
    bytes_mb: Math.min(1024, Math.ceil(blob.size / 1e6)),
  };
  if (hostSave) return hostSave(blob, name, report, info).then(showSave);
  const start = performance.now();
  report("requested", info);
  const a = el("a");
  a.download = name;
  a.href = URL.createObjectURL(blob);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  report("browser_started", { ms: Math.min(86400000, Math.max(0, Math.round(performance.now() - start))) });
  return showSave(true);
}
// A native chooser can return after host cancellation or a panel switch.
// Detach that chooser and keep a fresh input for the next selection.
export function resetPicker(input) {
  const next = input.cloneNode();
  next.onchange = input.onchange;
  next.oncancel = input.oncancel;
  input.onchange = input.oncancel = null;
  input.replaceWith(next);
  return next;
}

export function playFile(ctx, blob, video = false) {
  const media = el(video ? "video" : "audio");
  media.controls = true;
  media.playsInline = true;
  media.src = ctx.url(blob);
  return media;
}
// Results may be ready before a slow host advertises text sharing.
export function appendShare(ctx, bar, send) {
  if (ctx.isStandalone()) return;
  send.dataset.share = "";
  send.hidden = !ctx.isConnected();
  bar.append(send);
}

export async function copyResult(text) {
  const report = outcome("action_taken");
  try {
    await navigator.clipboard.writeText(text);
    report("copied", {target:"result"});
  } catch (err) {
    report("copy_failed", {target:"result"});
    throw err;
  }
}

export function actions(ctx, area, name) {
  let revision = 0, timer;
  function resetCopy() {
    revision++;
    clearTimeout(timer);
    copy.textContent = "Copy";
  }
  const copy = button("Copy", async () => {
    resetCopy();
    const attempt = revision;
    try {
      await copyResult(area.value);
      if (attempt !== revision) return;
      copy.textContent = "Copied";
    } catch {
      if (attempt !== revision) return;
      area.hidden = false;
      area.select();
      copy.textContent = "Select & copy";
    }
    timer = setTimeout(resetCopy, 1800);
  });
  const bar = line(
    button("Save TXT", () => save(new Blob([area.value], { type: "text/plain" }), name + ".txt"), true),
    copy,
  );
  const send = button("Send to chat", async () => {
    if (send.ariaBusy === "true") return;
    send.ariaBusy = "true";
    send.textContent = "Sending…";
    const text = area.value;
    const ok = await ctx.onSendToHost({ summary: text, structured: { text } });
    send.ariaBusy = "false";
    if (text !== area.value) return;
    send.textContent = ok ? "Sent" : "Use Copy";
  });
  appendShare(ctx, bar, send);
  return { bar, resetFeedback() {
    resetCopy();
    send.textContent = "Send to chat";
  } };
}

// Only pass a tool path to the host, never the selected file or editor contents.
export function browserLink(app, id) {
  const link = el("a", "note", "tooldrawer.app/" + (directoryBuild ? "claude/" : "") + id);
  link.href = "https://" + link.textContent;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.onclick = async event => {
    if (!app?.getHostCapabilities()?.openLinks) return;
    event.preventDefault();
    try {
      const result = await app.openLink({ url: link.href }, { timeout: 8000 });
      if (!result.isError) return;
    } catch { /* Sandboxes can deny navigation. Leave a selectable URL. */ }
    const address = el("span", "note", "Copy this address into your browser. " + link.href);
    address.setAttribute("role", "status");
    address.style.userSelect = "text";
    link.replaceWith(address);
  };
  return link;
}
