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
export function playFile(ctx, blob, video = false) {
  const media = el(video ? "video" : "audio");
  media.controls = true;
  media.playsInline = true;
  media.src = ctx.url(blob);
  return media;
}
export function actions(ctx, area, name) {
  let revision = 0, timer, send;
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
      area.select();
      copy.textContent = "Select & copy";
    }
    timer = setTimeout(resetCopy, 1800);
  });
  const bar = line(
    button("Save TXT", () => save(new Blob([area.value], { type: "text/plain" }), name + ".txt"), true),
    copy,
  );
  if (ctx.isConnected()) {
    send = button("Send to chat", async () => {
      const text = area.value;
      const ok = await ctx.onSendToHost({ summary: text, structured: { text } });
      if (text !== area.value) return;
      send.textContent = ok ? "Sent" : "Use Copy";
    });
    bar.append(send);
  }
  return { bar, resetFeedback() {
    resetCopy();
    if (send) send.textContent = "Send to chat";
  } };
}
