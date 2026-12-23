import { outcome, reportError, control, firstValue } from "../ui/metrics.js";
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
export function line(...children) {
  const node = el("div", "rail");
  node.append(...children);
  return node;
}

// Keep the safe action first. Native confirm is often blocked in chat, and
// switching tools closes this kind of dialog without discarding anything.
export function editGuard(id) {
  let active;
  return function ask(prompt, go, replaceLabel = "Discard edits") {
    // Escape clears .open immediately. Its close event can arrive after
    // the next file selection, so it must not block or clear a new prompt.
    if (active?.open) return;
    const dialog = el("dialog", "host-save"), content = el("div", "studio"),
      message = el("div", "note", prompt);
    active = dialog;
    dialog.setAttribute("aria-label", "Unsaved edits");
    message.id = id + "-unsaved";
    dialog.setAttribute("aria-describedby", message.id);
    content.append(message, line(button("Keep editing", () => dialog.close()), button(replaceLabel, () => dialog.close("discard"))));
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

// Encode a canvas as PNG in a worker, to the same bytes as its own toBlob. In Safari toBlob holds
// the page: a third of a second for a 12 megapixel photo on a laptop, longer on a phone. Resolves
// to null where a worker cannot do it (an older browser, a strict chat host), so use toBlob then.
// Chrome and Firefox copy the picture at once and encode it off the page, so theirs is better:
// a GPU restart cannot reach the copy, and it left the worker without an answer.
export async function encodePng(canvas) {
  if (/Chrom(e|ium)\/|Firefox\//.test(navigator.userAgent)) return null;
  let worker, timer;
  try {
    const image = await createImageBitmap(canvas);
    const source = URL.createObjectURL(new Blob([`onmessage = async ({ data }) => {
      try {
        const canvas = new OffscreenCanvas(data.width, data.height);
        canvas.getContext("bitmaprenderer").transferFromImageBitmap(data);
        postMessage(await canvas.convertToBlob({ type: "image/png" }));
      } catch { postMessage(null); }
    }`], { type: "text/javascript" }));
    try { worker = new Worker(source); } finally { URL.revokeObjectURL(source); }
    const blob = await new Promise((resolve) => {
      worker.onmessage = ({ data }) => resolve(data);
      worker.onerror = (event) => { event.preventDefault?.(); resolve(null); };
      timer = setTimeout(resolve, 10000, null);
      worker.postMessage(image, [image]);
    });
    return blob instanceof Blob && blob.size ? blob : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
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
    if (notice) {
      clearTimeout(noticeTimer);
      notice.textContent = hostSave ? "Saved" : "Download started";
      noticeTimer = setTimeout(() => notice.textContent = "", 2000);
    }
  }
  return ok;
}
/** A download name that starts with the source file's own name, such as `mug-cutout.png` for `mug.jpg`. */
export function outputName(source, ending, fallback = ending) {
  const base = String(source || "")
    .replace(/\.[^.]+$/, "")
    .normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base ? base + "-" + ending : fallback;
}
export function save(blob, name) {
  // Time to first value, when a saved file is the first result after an input.
  firstValue(undefined, "export_ready");
  const report = outcome("export");
  const kind = (blob?.type || "").split("/")[0];
  const info = {
    format: ["audio", "video", "image", "text", "application"].includes(kind) ? kind : "other",
    bytes_mb: Math.min(1024, Math.ceil(blob.size / 1e6)),
  };
  if (hostSave) return hostSave(blob, name, report, info).then(showSave);
  const start = performance.now();
  report("requested", info);
  const a = el("a");
  a.download = name;
  try {
    a.href = URL.createObjectURL(blob);
    document.body.append(a);
    a.click();
  } catch (err) {
    // A sandboxed frame can refuse the download outright.
    const framed = (() => { try { return self !== top; } catch { return false; } })();
    reportError("export", framed && err?.name === "SecurityError"
      ? { name: err.name, message: err.message, code: "download_blocked" } : err, info);
    a.remove();
    if (a.href) URL.revokeObjectURL(a.href);
    throw err;
  }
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

export async function copyResult(text, target = "result") {
  const report = outcome("action_taken");
  let clipboardError;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      report("copied", {target});
      return;
    }
    clipboardError = new Error("Clipboard API unavailable");
  } catch (err) {
    clipboardError = err;
  }
  // Sandboxed chat iframes often block the async Clipboard API via Permissions-Policy
  // while still allowing document.execCommand("copy") inside a user gesture.
  try {
    const prev = document.activeElement;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
    document.body.appendChild(ta);
    ta.focus?.({ preventScroll: true });
    ta.select?.();
    ta.setSelectionRange?.(0, text.length);
    const ok = typeof document.execCommand === "function" && document.execCommand("copy");
    ta.remove?.();
    if (prev && prev !== document.body && typeof prev.focus === "function") prev.focus({ preventScroll: true });
    if (ok) {
      report("copied", {target});
      return;
    }
  } catch (err) {
    clipboardError ||= err;
  }
  report("copy_failed", {target});
  reportError("output", clipboardError);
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
    control("host.send_context", { tool: ctx.tool?.id });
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

// Only pass a tool path to the host, never the selected file or editor contents.
export function browserLink(app, id) {
  const link = el("a", "note", "tooldrawer.app/" + (directoryBuild ? "claude/" : "") + id);
  link.href = "https://" + link.textContent;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const toolUrl = link.href;
  let help, watch;
  // Keep the link and its sentence. Add an address one tap can select.
  function explain() {
    help?.remove();
    help = el("span", "note");
    const address = el("span", "", link.href);
    address.style.cssText = "-webkit-user-select:all;user-select:all;overflow-wrap:anywhere";
    help.append(" Nothing opened? Copy this address into your browser. ", address);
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
    if (link.href === toolUrl && !link.dataset?.tdControl) control("host.open_link", { tool: id });
    try {
      const result = await app.openLink({ url: link.href }, { timeout: 8000 });
      if (!result.isError) return help?.remove();
      reportError("host", { name: "Error", message: "open link refused", code: "host_refused" });
    } catch (err) {
      // Sandboxes can deny navigation. Leave a selectable URL.
      reportError("host", err);
    }
    explain();
  };
  return link;
}
