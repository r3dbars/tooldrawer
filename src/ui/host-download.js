// Only installed in the MCP frame. A host save shares file contents, even
// when it posts no chat message. Never retry it without another confirmation.
import { el, button, line, setHostSave, browserLink } from "../tools/controls.js";

const elapsed = start => Math.min(86400000, Math.max(0, Math.round(performance.now() - start)));

async function encodePart(blob, signal) {
  signal.throwIfAborted();
  const reader = new FileReader();
  const abort = () => reader.abort();
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await new Promise((resolve, reject) => {
      reader.onerror = () => reject(reader.error);
      reader.onabort = () => reject(signal.reason);
      reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
      reader.readAsDataURL(blob);
    });
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function base64(blob, signal) {
  // The host needs one string. Bound each FileReader input and keep padding
  // at the very end by reading a multiple of three bytes at a time.
  const chunkSize = 3 * 1024 * 1024;
  if (blob.size <= chunkSize) return encodePart(blob, signal);
  let encoded = "";
  for (let start = 0; start < blob.size; start += chunkSize) {
    encoded += await encodePart(blob.slice(start, start + chunkSize), signal);
  }
  return encoded;
}

export function installHostDownloads(app) {
  let pending;
  setHostSave(async (blob, name, report, info) => {
    if (pending) return false;
    const start = performance.now();
    report("requested", info);
    let closeAction = "declined", encode_ms;
    const dialog = pending = el("dialog", "host-save");
    const content = el("div", "studio");
    const message = el("div", "note");
    message.setAttribute("role", "status");
    const close = button("Close", () => dialog.close());
    // Keep Close first. Sandboxed frames may block the autofocus attribute,
    // and holding Enter on Save must never grant consent.
    message.id = "save-explanation";
    dialog.setAttribute("aria-describedby", message.id);
    const actions = line(close);
    dialog.append(content);
    content.append(message, actions);
    dialog.setAttribute("aria-label", "Save file");
    document.body.append(dialog);
    const isText = blob.type.startsWith("text/");
    const controller = new AbortController();
    const { signal } = controller;

    function finish(action) {
      const data = { ms: elapsed(start) };
      if (encode_ms !== undefined) data.encode_ms = encode_ms;
      report(action, data);
    }

    async function fallback(action, reason) {
      // A user may leave the chat without ever dismissing this message.
      closeAction = null;
      finish(action);
      actions.replaceChildren(close);
      close.textContent = "Close";
      message.textContent = reason + " ";
      if (isText) {
        message.append("Select and copy your result.");
        const area = el("textarea", "paper");
        area.setAttribute("aria-label", "Result to copy");
        area.readOnly = true;
        area.value = await blob.text();
        if (!dialog.open) return;
        content.insertBefore(area, actions);
      } else {
        message.append("Open the tool in a browser and run it there to save a copy.");
        const id = document.querySelector("main:not([hidden])").dataset.panel;
        const link = browserLink(app, id);
        link.className = "studio-btn primary";
        link.textContent = "Open tool";
        actions.prepend(link);
        if (!app.getHostCapabilities()?.openLinks) {
          message.append(" ", link.href);
          message.style.userSelect = "text";
        }
      }
    }

    async function download() {
      closeAction = "unconfirmed";
      finish("approved");
      actions.replaceChildren(close);
      close.textContent = "Stop waiting";
      close.focus();
      message.textContent = "Waiting for the chat app. The file may still save if you stop waiting.";
      const encodeStart = performance.now();
      try {
        const resource = { uri: "file:///" + encodeURIComponent(name), mimeType: blob.type.split(";")[0] || "application/octet-stream" };
        // Preserve the CSV byte order mark for spreadsheets opened in Excel.
        if (isText) resource.text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await blob.arrayBuffer());
        else resource.blob = await base64(blob, signal);
        if (!dialog.open) return;
        encode_ms = elapsed(encodeStart);
        finish("host_requested");
        const result = await app.downloadFile({ contents: [{ type: "resource", resource }] }, { signal, timeout: 60000 });
        if (!dialog.open) return;
        if (!result.isError) return dialog.close("saved");
      } catch (error) {
        if (!dialog.open) return;
        if (error?.code === -32001 || /timed? ?out/i.test(error?.message)) {
          return fallback("timeout", "The chat app did not confirm the save. Check Downloads before retrying.");
        }
      }
      await fallback("failed", "Download did not finish. You can try again.");
    }

    try {
      // Open before reading the file so navigation can always dismiss it.
      const closed = new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
      dialog.showModal();
      close.focus({ preventScroll: true });
      if (app.getHostCapabilities()?.downloadFile) {
        message.textContent = "Allow this chat app to receive the contents of " + name + " for download? ToolDrawer won’t add it to the assistant’s context.";
        // The host protocol still requires a single base64 string. Warn
        // before allocating that copy and offer a low-memory alternative.
        if (!isText && blob.size >= 32 * 1024 * 1024) {
          message.append(" This " + Math.ceil(blob.size / 1048576) + " MiB file needs extra memory. To save outside chat, rerun in ");
          message.append(browserLink(app, document.querySelector("main:not([hidden])").dataset.panel), ".");
        }
        actions.append(button("Save via chat app", download, true));
        finish("dialog_opened");
      } else {
        await fallback("unsupported", "This chat cannot save files.");
      }
      await closed;
      if (closeAction) finish(dialog.returnValue === "saved" ? "host_confirmed" : closeAction);
      return dialog.returnValue === "saved";
    } finally {
      controller.abort();
      dialog.remove();
      pending = null;
    }
  });
}
