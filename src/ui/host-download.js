// Only installed in the MCP frame. A host save shares file contents, even
// when it posts no chat message. Never retry it without another confirmation.
import { el, button, line, setHostSave, browserLink, browserAddress, revokeAfterDownload } from "../tools/controls.js";
import { showBeside } from "./components/beside.js";

// A failure with no thrown error (host refusal, missing capability) still
// reports a fixed reason. The message is a developer constant, never a name.
const reason = (code, message) => Object.assign(new Error(message), { code });
// Keep the original error name and message, but name the reason when the
// wording alone cannot tell it apart. Copy fields: DOMException getters throw
// on a derived object.
function because(error, code) {
  const copy = reason(code, String(error?.message ?? error ?? ""));
  if (typeof error?.name === "string") copy.name = error.name;
  if (Number.isInteger(error?.status)) copy.status = error.status;
  return copy;
}
// Before the host request only reading or encoding the file can fail.
const ENCODE_CODES = { NotReadableError: "encode_failed", RangeError: "out_of_memory" };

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

export function installHostDownloads(app, state = {}) {
  let pending;
  setHostSave(async (blob, name, report, info) => {
    // close() clears open immediately, but its close event runs in a later task.
    if (pending?.open) return false;
    pending?.remove();
    const start = performance.now();
    report("requested", info);
    let closeAction = "declined", encode_ms;
    const dialog = pending = el("dialog", "host-save");
    const content = el("div", "studio");
    const message = el("div", "note");
    message.setAttribute("role", "status");
    const close = button("Cancel", () => dialog.close());
    // Keep Cancel first. Sandboxed frames may block the autofocus attribute,
    // and holding Enter on Save must never grant consent.
    message.id = "save-explanation";
    dialog.setAttribute("aria-describedby", message.id);
    const actions = line(close);
    dialog.append(content);
    content.append(message, actions);
    dialog.setAttribute("aria-label", "Save file");
    document.body.append(dialog);
    const mime = blob.type.split(";")[0].trim().toLowerCase();
    const isText = mime.startsWith("text/") || mime === "application/json" || mime === "application/x-subrip";
    const controller = new AbortController();
    const { signal } = controller;

    function finish(action) {
      const data = { ms: elapsed(start) };
      if (encode_ms !== undefined) data.encode_ms = encode_ms;
      report(action, data);
    }

    // A native download needs a fresh user gesture. It never sends bytes to
    // the host or claims success when sandbox policy blocks the download.
    let local, hint, localUsed = false;
    // The host requires one base64 string. A two-hour WAV would need
    // 922 million characters, beyond browser string limits. A long video too.
    const isVideo = blob.type.startsWith("video/");
    const directOnly = (isVideo || blob.type === "audio/wav") && blob.size > 200 * 1024 * 1024;
    function offerLocal() {
      if (!local) {
        local = el("a", "studio-btn");
        local.download = name;
        try {
          local.href = URL.createObjectURL(blob);
        } catch {
          local = null;
          return;
        }
        // Save Link As and dragging the link can bypass click.
        local.onclick = local.oncontextmenu = local.ondragstart = local.onauxclick = () => { localUsed = true; };
      }
      return local;
    }

    async function fallback(action, reason) {
      // A user may leave the chat without ever dismissing this message.
      closeAction = null;
      finish(action);
      // Close is already the only action. Detaching it here loses keyboard focus.
      close.textContent = "Close";
      message.textContent = reason + " ";
      // The finished file is here, so offer it before a second run. A frame can
      // block the download without telling us, so another way always stays beside it.
      // The message above already says what to do then. A new line would move the keys.
      hint?.remove();
      if (offerLocal()) {
        local.onclick = local.onauxclick;
        local.textContent = "Download";
        local.className = "studio-btn primary";
        actions.insertBefore(local, close);
      }
      if (isText) {
        message.append(local ? "Try Download, or select and copy your result." : "Select and copy your result.");
        const area = el("textarea", "paper");
        area.setAttribute("aria-label", "Result to copy");
        area.readOnly = true;
        try {
          area.value = await blob.text();
        } catch (error) {
          if (!dialog.open) return;
          report.error(error);
          message.textContent = reason + " ";
          return offerBrowser();
        }
        if (!dialog.open) return;
        content.insertBefore(area, actions);
      } else offerBrowser();

      function offerBrowser() {
        message.append(local ? "Try Download. If nothing arrives, open the tool in your browser and run it there."
          : "Open the tool in a browser and run it there to save a copy.");
        const id = document.querySelector("main:not([hidden])").dataset.panel;
        const link = browserLink(app, id, state.browserQuery);
        link.className = local ? "studio-btn" : "studio-btn primary";
        link.textContent = "Open tool";
        link.setAttribute("data-td-control", "delivery.open_in_browser");
        actions.insertBefore(link, close);
        if (!app.getHostCapabilities()?.openLinks) {
          message.append(" ", browserAddress(link));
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
      let sent = false;
      try {
        const resource = { uri: "file:///" + encodeURIComponent(name), mimeType: blob.type.split(";")[0] || "application/octet-stream" };
        // Preserve the CSV byte order mark for spreadsheets opened in Excel.
        if (isText) resource.text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await blob.arrayBuffer());
        else resource.blob = await base64(blob, signal);
        if (!dialog.open) return;
        encode_ms = elapsed(encodeStart);
        finish("host_requested");
        sent = true;
        const result = await app.downloadFile({ contents: [{ type: "resource", resource }] }, { signal, timeout: 60000 });
        if (!dialog.open) return;
        if (!result.isError) return dialog.close("saved");
        // The host's own error text may quote the file name. Report a reason only.
        report.error(reason("host_refused", "Host refused the download"));
      } catch (error) {
        if (!dialog.open) return;
        if (error?.code === -32001 || /timed? ?out/i.test(error?.message)) {
          report.error(because(error, "host_timeout"));
          return fallback("timeout", "The chat app did not confirm the save. Check Downloads before retrying.");
        }
        // Before the request, encoding failed (memory, FileReader). After it,
        // the host rejected the call: keep its original name and message.
        const code = !sent && ENCODE_CODES[error?.name];
        report.error(code ? because(error, code) : error);
      }
      await fallback("failed", "The save did not finish.");
    }

    try {
      // Open before reading the file so navigation can always dismiss it.
      const closed = new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
      showBeside(dialog);
      close.focus({ preventScroll: true });
      if (directOnly) {
        await fallback("unsupported", "This " + (isVideo ? "video" : "WAV") + " is too large to send through chat.");
      } else if (app.getHostCapabilities()?.downloadFile) {
        message.textContent = "Save " + name + "? The chat app gets the file to save it. The assistant won’t see it.";
        // The host protocol still requires a single base64 string. Warn
        // before allocating that copy and offer a low-memory alternative.
        if (!isText && blob.size >= 32 * 1024 * 1024) {
          message.append(" This " + Math.ceil(blob.size / 1e6) + " MB file needs extra memory. To save outside chat, rerun in ");
          const large = browserLink(app, document.querySelector("main:not([hidden])").dataset.panel, state.browserQuery);
          large.setAttribute("data-td-control", "delivery.large_file_browser");
          message.append(large, ".");
        }
        if ((/chatgpt|openai/i.test(app.getHostVersion?.()?.name) ||
            globalThis.origin === "https://tooldrawer-app.web-sandbox.oaiusercontent.com") && offerLocal()) {
          local.textContent = "Download directly";
          actions.append(local);
          hint = el("div", "note");
          hint.setAttribute("role", "status");
          content.append(hint);
          local.onclick = () => {
            localUsed = true;
            hint.textContent = "Check Downloads. If your browser blocked the file, try another save option.";
          };
        }
        actions.append(button("Save", download, true));
        finish("dialog_opened");
      } else {
        report.error(reason("host_unsupported", "Host cannot download files"));
        await Promise.race([closed, fallback("unsupported", "This chat app can’t save files for you.")]);
      }
      await closed;
      if (closeAction) finish(dialog.returnValue === "saved" ? "host_confirmed" : closeAction);
      return dialog.returnValue === "saved";
    } finally {
      if (local) {
        if (localUsed) revokeAfterDownload(local.href);
        else URL.revokeObjectURL(local.href);
      }
      controller.abort();
      dialog.remove();
      if (pending === dialog) pending = null;
    }
  });
}
