import { markReported } from "../telemetry/reported.js";
import { outcome, control, firstValue } from "../ui/metrics.js";
import { legacyCopy } from "../ui/legacy-copy.js";
import { reportHostError } from "../ui/host-error.js";
import { directoryBuild } from "../edition.js";
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
// A thumb that lands on a slider and then scrolls the page has not changed it. Some phones move
// a slider to the finger as it lands, so the value goes back when the browser takes the touch
// for a scroll (pointercancel). The slider's own input handler sees the restored value.
export function scrollSafe(field) {
  let landed = null;
  field.addEventListener("pointerdown", (e) => { landed = e.pointerType === "touch" ? field.value : null; });
  field.addEventListener("pointerup", () => { landed = null; });
  field.addEventListener("pointercancel", () => {
    if (landed != null && field.value !== landed) {
      field.value = landed;
      field.dispatchEvent(new Event("input"));
    }
    landed = null;
  });
  return field;
}
export function button(label, fn, primary = false) {
  const node = el("button", primary ? "studio-btn primary" : "studio-btn", label);
  node.type = "button";
  node.onclick = fn;
  return node;
}
// A fast failure can finish before the browser blurs an inert control.
// Leave a new choice and a background chat panel alone.
export function focusIfLost(target, previous, options) {
  const active = document.activeElement;
  if (target && (active === document.body || previous && active === previous) && document.hasFocus()) target.focus(options);
}
// Done with a text field. A finger's keyboard should close. A real one keeps its place.
export function leaveField(field) {
  if (globalThis.matchMedia?.("(pointer: coarse)").matches) field.blur();
}
export function line(...children) {
  const node = el("div", "rail");
  node.append(...children);
  return node;
}

// Keep the safe action first. Native confirm is often blocked in chat, and
// switching tools closes this kind of dialog without discarding anything.
export function editGuard(id) {
  let active;
  return function ask(prompt, go, replaceLabel = "Discard edits", keepLabel) {
    // Escape clears .open immediately. Its close event can arrive after
    // the next file selection, so it must not block or clear a new prompt.
    if (active?.open) return;
    const dialog = el("dialog", "host-save edit-guard"), content = el("div", "studio"),
      message = el("div", "note", prompt);
    active = dialog;
    dialog.setAttribute("aria-label", keepLabel ? replaceLabel : "Unsaved edits");
    message.id = id + "-unsaved";
    dialog.setAttribute("aria-describedby", message.id);
    content.append(message, line(button(keepLabel || "Keep editing", () => dialog.close(), true), button(replaceLabel, () => dialog.close("discard"))));
    dialog.append(content);
    dialog.addEventListener("close", () => {
      if (active === dialog) active = null;
      dialog.remove();
      if (dialog.returnValue === "discard") go();
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  };
}

// Let the page draw and take input, then carry on at once. A chained setTimeout(0) waits at least
// 4 ms after a few rounds (far longer in a hidden tab), which made long files take half as long
// again. scheduler.yield() runs ahead of the page's frames in Chrome, so it would stall the page.
export function nextTask() {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(null);
  });
}

// Fades the last line of a scrolling list while there is more below it.
export function fadeMore(box) {
  const check = () => box.classList.toggle("has-more", box.scrollHeight - box.clientHeight - box.scrollTop > 2);
  box.addEventListener("scroll", check, { passive: true });
  if (typeof ResizeObserver === "function") new ResizeObserver(check).observe(box);
  if (typeof MutationObserver === "function") new MutationObserver(check).observe(box, { childList: true, subtree: true, characterData: true });
}

// Keep the current word in view during playback, but never fight a reader's
// swipe, including the momentum after they lift their finger.
export function followWords(scroller) {
  let resume = 0, touching = false, following = null;
  function hold(event) {
    if (event.touches) touching = event.touches.length > 0;
    following = null;
    resume = performance.now() + 2500;
  }
  for (const event of ["touchstart", "touchend", "touchcancel", "wheel", "keydown", "focusin", "pointerdown"])
    scroller.addEventListener(event, hold, { passive: true });
  scroller.addEventListener("scroll", event => {
    // Assistive navigation and scrollbar drags can start with a bare scroll.
    // Ignore only the scroll that this player just requested.
    if (following !== null && Math.abs(scroller.scrollTop - following) < 1) following = null;
    else hold(event);
  }, { passive: true });
  return word => {
    if (!word || touching || performance.now() < resume || scroller.scrollHeight <= scroller.clientHeight) return;
    const box = scroller.getBoundingClientRect(), rect = word.getBoundingClientRect();
    if (rect.top < box.top || rect.bottom > box.bottom) {
      const target = scroller.scrollTop + rect.top - box.top - scroller.clientHeight / 3;
      following = Math.max(0, Math.min(target, scroller.scrollHeight - scroller.clientHeight));
      scroller.scrollTop = following;
    }
  };
}

export function editor(text, label) {
  const area = el("textarea", "paper");
  area.value = text;
  area.placeholder = label;
  area.setAttribute("aria-label", label);
  area.spellcheck = false;
  return area;
}
let hostSave, noticeTimer, saveKey;
const justSaved = new Set();
// Safari leaves focus where it was when a button is clicked, so remember the Save key itself.
if (typeof __SITE_BUILD__ !== "undefined") {
  const anew = () => justSaved.clear();
  globalThis.document?.addEventListener?.("click", (event) => {
    // The download itself clicks a link.
    const node = event.target.closest?.("button");
    if (!node) return;
    // A second press on Save just after its download started is part of the first one.
    if (justSaved.has(node)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    // After any other press or a change, Save may have something new to save.
    anew();
    // Play, Copy or the space bar can be pressed while a save is still being made.
    if (/^\s*save/i.test(node.ariaLabel || node.textContent)) saveKey = node;
  }, true);
  globalThis.document?.addEventListener?.("input", anew, true);
  globalThis.document?.addEventListener?.("keydown", (event) => { if (event.key !== "Enter" && event.key !== " ") anew(); }, true);
}
export function setHostSave(fn) {
  hostSave = fn;
}
// On the website the Save key says it for two seconds, over its own label, so nothing moves.
function sayOnButton(node) {
  if (!node?.closest(".studio") || node.offsetWidth < 90) return false;
  // While it says Saved, the key's own text is see-through. A second press keeps the ink from the first.
  if (!node.dataset.saved) node.style.setProperty("--saved-ink", getComputedStyle(node).color);
  node.dataset.saved = "Saved";
  clearTimeout(node.savedTimer);
  node.savedTimer = setTimeout(() => { delete node.dataset.saved; }, 2000);
  return true;
}
// A save can restore focus after the notice appears. Keep the control
// readable as the person tabs to the next action.
function avoidFocus() {
  const control = document.activeElement, notice = document.getElementById("saveNotice");
  if (!notice?.textContent || !control?.matches(":focus-visible")) return;
  const field = control.getBoundingClientRect(), box = notice.getBoundingClientRect();
  if (field.bottom > box.top && field.top < box.bottom)
    notice.classList.toggle("above", field.top > box.height + 12);
}
// File tools share a status message. Voice and Transcribe confirm on the button.
function showSave(ok, key) {
  if (ok && document.querySelector("main:not([hidden]) > .studio:not([hidden])")) {
    const notice = document.getElementById("saveNotice");
    if (notice) {
      clearTimeout(noticeTimer);
      notice.textContent = "Saved";
      if (typeof __SITE_BUILD__ !== "undefined") notice.classList.toggle("on-button", sayOnButton(key));
      notice.ownerDocument?.addEventListener("focusin", avoidFocus);
      avoidFocus();
      noticeTimer = setTimeout(() => {
        notice.ownerDocument?.removeEventListener("focusin", avoidFocus);
        notice.textContent = "";
        notice.classList?.remove("above");
      }, 2000);
    }
  }
  return ok;
}
// The browser may still be reading a download. Keep only the URL alive
// during the grace period, not the detached link or its dialog and handlers.
export function revokeAfterDownload(url) {
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
// `key` is the button that asked for the file. A tool whose saves can overlap passes it.
export function save(blob, name, key = saveKey) {
  // Time to first value, when a saved file is the first result after an input.
  firstValue(undefined, "export_ready");
  const report = outcome("export");
  const kind = (blob?.type || "").split("/")[0];
  const info = {
    format: ["audio", "video", "image", "text", "application"].includes(kind) ? kind : "other",
    bytes_mb: Math.min(1024, Math.ceil(blob.size / 1e6)),
  };
  if (hostSave) return hostSave(blob, name, report, info).then(ok => showSave(ok, key));
  const start = performance.now();
  const elapsed = () => Math.min(86400000, Math.max(0, Math.round(performance.now() - start)));
  report("requested", info);
  const a = el("a");
  a.download = name;
  try {
    a.href = URL.createObjectURL(blob);
    document.body.append(a);
    // Document capture can stop the click before it reaches the link.
    // Read the same event after bubbling, when cancellation is final.
    const view = document.defaultView;
    let click;
    const remember = event => { if (event.target === a) click = event; };
    view?.addEventListener("click", remember, true);
    try { a.click(); }
    finally { view?.removeEventListener("click", remember, true); }
    if (click?.defaultPrevented) {
      a.remove();
      URL.revokeObjectURL(a.href);
      report("declined", { ms: elapsed() });
      return false;
    }
  } catch (err) {
    // A sandboxed frame can refuse the download outright.
    const framed = (() => { try { return self !== top; } catch { return false; } })();
    report.error(framed && err?.name === "SecurityError"
      ? { name: err.name, message: err.message, code: "download_blocked" } : err, info);
    a.remove();
    if (a.href) URL.revokeObjectURL(a.href);
    throw markReported(err);
  }
  a.remove();
  revokeAfterDownload(a.href);
  if (typeof __SITE_BUILD__ !== "undefined") {
    justSaved.add(key);
    setTimeout(() => justSaved.delete(key), 2000);
  }
  report("browser_started", { ms: elapsed() });
  return showSave(true, key);
}
// A native chooser can return after host cancellation or a panel switch.
// Detach that chooser and keep a fresh input for the next selection.
export function resetPicker(input) {
  // Chrome clones the selection too, so choosing the same file again would fire cancel.
  input.value = "";
  const next = input.cloneNode();
  next.onchange = input.onchange;
  next.oncancel = input.oncancel;
  input.onchange = input.oncancel = null;
  input.replaceWith(next);
  return next;
}

export function copyFocus(button) {
  const start = document.activeElement, foreground = document.hasFocus?.();
  return () => (!foreground || document.hasFocus()) &&
    [document.body, button, start].includes(document.activeElement);
}

export async function copyResult(text, target = "result", canFallback = () => true, isCurrent = () => true) {
  const report = outcome("action_taken");
  let clipboardError;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      if (isCurrent()) report("copied", {target});
      return;
    }
    clipboardError = new Error("Clipboard API unavailable");
  } catch (err) {
    clipboardError = err;
  }
  // A late refusal belongs to the old result, not the next active run.
  if (!isCurrent()) throw clipboardError;
  // A chat's frame often blocks the clipboard API and still allows a copy during a tap.
  try {
    // The fallback focuses a temporary text box, even in a background frame.
    if (canFallback() && legacyCopy(text)) {
      report("copied", {target});
      return;
    }
  } catch { /* The first error says why. */ }
  report("copy_failed", {target});
  report.error(clipboardError);
  throw clipboardError;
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
      copy.textContent = "Select and copy";
    }
    timer = setTimeout(resetCopy, 1800);
  });
  const bar = line(
    button("Save TXT", () => save(new Blob([area.value], { type: "text/plain" }), name + ".txt"), true),
    copy,
  );
  const send = button("Send to chat", async () => {
    if (send.ariaBusy === "true") return;
    control("host.send_context", { tool: ctx.tool?.id });
    send.ariaBusy = "true";
    send.textContent = "Sending…";
    const text = area.value;
    const ok = await ctx.onSendToHost({ summary: text, structured: { text } });
    send.ariaBusy = "false";
    if (text !== area.value) return;
    send.textContent = ok ? "Sent" : "Use Copy";
  });
  // Results may be ready before a slow host advertises text sharing.
  if (!ctx.isStandalone()) {
    send.dataset.share = "";
    send.hidden = !ctx.isConnected();
    bar.append(send);
  }
  return { bar, resetFeedback() {
    resetCopy();
    send.textContent = "Send to chat";
  } };
}

// Without an openLink method a sandbox can silently block normal links.
// Allow navigation and offer help only if the card still has focus.
export function watchNavigation(explain) {
  const watch = new AbortController(), { signal } = watch;
  const left = () => watch.abort();
  globalThis.addEventListener?.("blur", left, { signal });
  document.addEventListener?.("visibilitychange", left, { signal });
  setTimeout(() => {
    if (signal.aborted) return;
    left();
    explain();
  }, 1000);
  return watch;
}

// Keep the selectable copy in sync if the host delivers the result after a refused link.
export function browserAddress(link) {
  const address = el("span", "", link.href);
  if (address.dataset) address.dataset.tdBrowser = link.href;
  address.style.cssText = "-webkit-user-select:all;user-select:all;overflow-wrap:anywhere";
  return address;
}

// Only pass a tool path to the host, never the selected file or editor contents.
export function browserLink(app, id, query = "") {
  const link = el("a", "note", "tooldrawer.app/" + (directoryBuild ? "claude/" : "") + id);
  link.href = "https://" + link.textContent + query;
  if (app && link.dataset) link.dataset.tdBrowser = link.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const toolUrl = link.href;
  let help, watch;
  // Keep the link and its sentence. Add an address one tap can select.
  function explain() {
    help?.remove();
    help = el("span", "note");
    help.append(" Nothing opened? Copy this address into your browser. ", browserAddress(link));
    help.setAttribute("role", "status");
    const after = link.nextSibling;
    if (after?.nodeType === 3) after.after(help);
    else link.parentElement?.append(help);
  }
  link.onclick = async event => {
    if (!app) return;
    watch?.abort();
    if (!app.getHostCapabilities()?.openLinks) {
      watch = watchNavigation(explain);
      return;
    }
    event.preventDefault();
    // Callers that reuse this link for another address or tag it count the press themselves.
    if (link.href === (link.dataset?.tdBrowser || toolUrl) && !link.dataset?.tdControl) control("host.open_link", { tool: id });
    try {
      const result = await app.openLink({ url: link.href }, { timeout: 8000 });
      if (!result.isError) return help?.remove();
      reportHostError();
    } catch (err) {
      // Sandboxes can deny navigation. Leave a selectable URL.
      reportHostError(err);
    }
    explain();
  };
  return link;
}
