// Loaded only by the MCP document. Do not send a local result through a host
// without an explicit choice. A refused request must not start a second save.
import { el, button, line, setHostSave } from "../tools/controls.js";

function encodePart(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    reader.readAsDataURL(blob);
  });
}

async function base64(blob) {
  // The host needs one string. Bound each FileReader input and keep padding
  // at the very end by reading a multiple of three bytes at a time.
  const chunkSize = 3 * 1024 * 1024;
  if (blob.size <= chunkSize) return encodePart(blob);
  let encoded = "";
  for (let start = 0; start < blob.size; start += chunkSize) {
    encoded += await encodePart(blob.slice(start, start + chunkSize));
  }
  return encoded;
}

export function installHostDownloads(app) {
  let pending = false;
  setHostSave(async (blob, name) => {
    if (pending) return false;
    pending = true;
    const dialog = el("dialog");
    const content = el("div", "studio");
    dialog.style.cssText = "margin:auto;max-width:min(340px,94vw);background:#22221f;color:#fff;padding:16px;border:1px solid #666;border-radius:14px";
    const message = el("p", "note");
    message.style.overflowWrap = "anywhere";
    const cancel = button("Close", () => dialog.close());
    const actions = line(cancel);
    dialog.append(content);
    content.append(message, actions);
    dialog.setAttribute("aria-label", "Save file");
    document.body.append(dialog);
    const isText = blob.type.startsWith("text/");
    try {
      if (!app.getHostCapabilities()?.downloadFile) {
        message.textContent = isText ? "Select and copy your result." :
          "This chat cannot save files. Open the tool in a browser and run it there to save a copy.";
        if (isText) {
          const area = el("textarea", "paper");
          area.readOnly = true;
          area.value = await blob.text();
          content.insertBefore(area, actions);
        } else {
          const link = el("a", "studio-btn primary", "Open tool");
          link.href = "https://tooldrawer.app/" + document.querySelector("main:not([hidden])").dataset.panel;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          if (app.getHostCapabilities()?.openLinks) link.onclick = event => {
            event.preventDefault();
            app.openLink({ url: link.href }).catch(() => { message.textContent = link.href; });
          };
          actions.prepend(link);
        }
      } else {
        message.textContent = "Allow this chat app to receive the contents of " + name + " for download? No message will be posted.";
        actions.prepend(button("Save via chat app", () => dialog.close("save"), true));
      }
      async function choose() {
        dialog.showModal();
        await new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
      }
      await choose();
      if (dialog.returnValue !== "save") return false;
      const resource = { uri: "file:///" + name, mimeType: blob.type.split(";")[0] || "application/octet-stream" };
      if (isText) resource.text = await blob.text();
      else resource.blob = await base64(blob);
      const result = await app.downloadFile({ contents: [{ type: "resource", resource }] }, { timeout: 600000 })
        .catch(() => ({ isError: true }));
      if (!result.isError) return true;
      message.textContent = "Download did not finish. You can try again.";
      actions.replaceChildren(cancel);
      await choose();
      return false;
    } catch {
      message.textContent = "Could not prepare this download. Try the tool in your browser.";
      actions.replaceChildren(cancel);
      if (!dialog.open) dialog.showModal();
      await new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
      return false;
    } finally {
      pending = false;
      dialog.remove();
    }
  });
}
