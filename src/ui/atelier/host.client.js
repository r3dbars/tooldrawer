const panel = document.querySelector("#panel"),
  web = document.querySelector("#web");
const receipt = document.querySelector(".receipt");
const menu = document.querySelector("select");
const main = document.querySelector("main");
const tabs = document.querySelectorAll(".tabs button");
let fileURL;
function switchView(view) {
  main.dataset.view = view;
  for (const tab of tabs) tab.setAttribute("aria-pressed", tab.dataset.view === view);
  const offscreen = view === "chat" ? web : panel;
  const pause = offscreen.contentDocument?.querySelector('#v-playBtn[aria-label="Pause"]');
  pause?.click();
}
for (const tab of tabs) tab.onclick = () => switchView(tab.dataset.view);
menu.onchange = () => (location.search = "?tool=" + menu.value + "&view=" + main.dataset.view);
if (new URLSearchParams(location.search).get("view") === "web") switchView("web");
function send(data) {
  panel.contentWindow.postMessage({ jsonrpc: "2.0", ...data }, location.origin);
}
function receiveFile(resource) {
  const name = decodeURIComponent(String(resource?.uri || "").split("/").pop() || "");
  const file =
    typeof resource?.blob === "string"
      ? Uint8Array.from(atob(resource.blob), (c) => c.charCodeAt(0))
      : resource?.text;
  if (!name || (typeof file !== "string" && !(file instanceof Uint8Array))) throw Error("No file contents");
  const link = document.createElement("a");
  if (fileURL) URL.revokeObjectURL(fileURL);
  fileURL = URL.createObjectURL(new Blob([file], { type: resource.mimeType || "application/octet-stream" }));
  link.href = fileURL;
  link.download = name;
  link.textContent = "Download " + name + " again";
  receipt.replaceChildren("The simulated chat received " + name + " and started a browser download. ", link);
  link.click();
}
addEventListener("message", (event) => {
  if (
    event.source !== panel.contentWindow ||
    event.origin !== location.origin ||
    event.data?.jsonrpc !== "2.0"
  )
    return;
  const { method, id } = event.data;
  const params = event.data.params || {};
  if (method === "ui/notifications/initialized") {
    send({ method: "ui/notifications/tool-result", params: offer });
    return;
  }
  if (method === "ui/notifications/size-changed") {
    if (Number.isFinite(params.height) && params.height > 0)
      panel.style.height = Math.min(1200, Math.max(240, Math.ceil(params.height))) + "px";
    return;
  }
  if (id == null) return;
  let result = {};
  if (method === "ui/initialize") {
    result = {
      protocolVersion: params.protocolVersion,
      hostInfo: { name: "ChatGPT", version: "local-preview" },
      hostCapabilities: { updateModelContext: { text: {}, structuredContent: {} }, downloadFile: {} },
      hostContext: { theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" },
    };
  } else if (method === "ui/download-file") {
    try {
      receiveFile(params.contents?.[0]?.resource);
    } catch {
      receipt.textContent = "The simulated chat could not read that file. Nothing was downloaded.";
      result = { isError: true };
    }
  } else if (method === "ui/update-model-context" && params._meta?.["tooldrawer/run-outcome"]) {
    // A run's status labels only. Keep the receipt about what the person shared.
  } else if (method === "ui/update-model-context") {
    const text = params.content?.find?.((part) => part?.type === "text")?.text;
    if (typeof text === "string" && text) {
      receipt.textContent = "Shared with this simulated chat only. No assistant received it. " + text;
    } else if (params.structuredContent != null) {
      receipt.textContent = "Shared structured results with this simulated chat only. No assistant received them.";
    } else {
      result = { isError: true };
    }
  } else if (method !== "ping") {
    send({ id, error: { code: -32601, message: "Unavailable in this preview" } });
    return;
  }
  send({ id, result });
});
panel.srcdoc = panelHtml.replaceAll("https://tooldrawer.app", location.origin);
web.addEventListener("load", () => {
  const doc = web.contentDocument;
  if (!doc?.body) return;
  doc.body.style.minHeight = "auto";
  new ResizeObserver(() => {
    if (doc.body.offsetHeight > 0)
      web.style.height = Math.min(1250, Math.ceil(doc.body.offsetHeight) + 2) + "px";
  }).observe(doc.body);
});
