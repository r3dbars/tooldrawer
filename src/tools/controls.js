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
let hostSave;
export function setHostSave(fn) {
  hostSave = fn;
}
export function save(blob, name) {
  if (hostSave) return hostSave(blob, name);
  const a = el("a");
  a.download = name;
  a.href = URL.createObjectURL(blob);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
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
      await navigator.clipboard.writeText(area.value);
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
