// Mount the real ToolDrawer MCP app inside a page, the way a chat host does.
// Same JSON-RPC messages as /compare-apps (src/ui/atelier/host.client.js):
// ui/initialize → ui/notifications/initialized → tool-result, plus size changes,
// downloads and model-context updates handled locally.
//
//   const app = await mountToolDrawer(iframe, 'voice', { onReady, onSize, onShare, onDownload, styles })
//   tools: any live tool id. The story's five open with their example arguments; any
//   other opens the way an AI opens it by name, open_tool with only its id
//   (/live-api/panel in src/worker/site.js).
//   styles (optional) is sent as MCP Apps hostContext.styles. Only pass what driver.js
//   hostStyles() returns: today that is null, because the panel ignores host styles.
//   app: { tool, offer, iframe, ready, doc(), destroy() }
//   app.ready resolves once the panel has finished its handshake (same moment as onReady).
//
// driver.js works on the returned app: giveFile, watch, whereFileGoes, shownTool.
//
// The panel runs in a srcdoc iframe on this page's origin, so its model files,
// examples and workers load from the local preview server.
const panelCache = new Map();
export function prefetchPanel(tool) {
  if (!panelCache.has(tool)) {
    const p = fetch('/live-api/panel?tool=' + encodeURIComponent(tool), {
      signal: AbortSignal.timeout(20000), mode: 'same-origin', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    }).then(async (res) => {
      if (!res.ok) throw Error('Could not load the ToolDrawer panel (' + res.status + ')');
      const data = await res.json();
      if (typeof data?.panelHtml !== 'string' || data?.offer?.structuredContent?.tab !== tool) throw Error('Unexpected ToolDrawer panel');
      return data;
    }).catch((e) => {
      panelCache.delete(tool);
      throw e;
    });
    panelCache.set(tool, p);
  }
  return panelCache.get(tool);
}

const FAST_PANEL_HTML = typeof __PANEL_HTML__ === 'string' && __PANEL_HTML__ ? __PANEL_HTML__ : '';
const PANEL_CHUNKS = typeof __PANEL_TOOL_CHUNKS__ === 'object' && __PANEL_TOOL_CHUNKS__ ? __PANEL_TOOL_CHUNKS__ : null;

export async function mountToolDrawer(iframe, tool, hooks = {}) {
  const offerP = prefetchPanel(tool);
  let panelHtml = FAST_PANEL_HTML;
  let initialOffer = null;
  if (!panelHtml) {
    const data = await offerP;
    panelHtml = data.panelHtml;
    initialOffer = data.offer;
  }
  const send = (data) => iframe.contentWindow?.postMessage({ jsonrpc: '2.0', ...data }, location.origin);
  const theme = 'dark';
  let markReady, failReady, settled = false, destroyed = false;
  const ready = new Promise((resolve, reject) => {
    markReady = () => { if (!settled) { settled = true; resolve(); } };
    failReady = (err) => { if (!settled) { settled = true; reject(err); } };
  });
  offerP.catch((err) => { if (!destroyed) failReady(err); });
  function onMessage(event) {
    if (event.source !== iframe.contentWindow || event.origin !== location.origin || event.data?.jsonrpc !== '2.0') return;
    const { method, id } = event.data;
    const params = event.data.params || {};
    if (method === 'ui/notifications/initialized') {
      const deliver = (offer) => {
        if (destroyed) return;
        send({ method: 'ui/notifications/tool-result', params: offer });
        markReady();
        hooks.onReady?.();
      };
      if (initialOffer) deliver(initialOffer);
      else offerP.then((d) => deliver(d.offer), failReady);
      return;
    }
    if (method === 'ui/notifications/size-changed') {
      if (Number.isFinite(params.height) && params.height > 0) {
        const h = Math.min(1200, Math.max(200, Math.ceil(params.height)));
        iframe.style.height = h + 'px';
        hooks.onSize?.(h);
      }
      return;
    }
    if (id == null) return;
    let result = {};
    if (method === 'ui/initialize') {
      result = {
        protocolVersion: params.protocolVersion,
        hostInfo: { name: 'ToolDrawer homepage', version: '1' },
        hostCapabilities: { downloadFile: {}, ...(hooks.onShare && { updateModelContext: { text: {}, structuredContent: {} } }) },
        hostContext: hooks.styles ? { theme, styles: hooks.styles } : { theme },
      };
    } else if (method === 'ui/download-file') {
      const resource = params.contents?.[0]?.resource;
      try {
        const name = decodeURIComponent(String(resource?.uri || '').split('/').pop() || 'tooldrawer-file');
        const bytes = typeof resource?.blob === 'string' ? Uint8Array.from(atob(resource.blob), (c) => c.charCodeAt(0)) : resource?.text;
        if (!(bytes instanceof Uint8Array) && typeof bytes !== 'string') throw Error('No file contents');
        const url = URL.createObjectURL(new Blob([bytes], { type: resource?.mimeType || 'application/octet-stream' }));
        const a = document.createElement('a');
        a.href = url; a.download = name; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        hooks.onDownload?.(name);
      } catch {
        result = { isError: true };
      }
    } else if (method === 'ui/update-model-context' && hooks.onShare) {
      const text = params.content?.find?.((p) => p?.type === 'text')?.text;
      hooks.onShare?.(text || params.structuredContent || null);
    } else if (method !== 'ping') {
      send({ id, error: { code: -32601, message: 'Unavailable on the homepage preview' } });
      return;
    }
    send({ id, result });
  }
  addEventListener('message', onMessage);
  const chunkKey = tool === 'voice' ? 'voice' : (tool === 'transcribe' || tool === 'youtube') ? 'transcribe' : 'studio';
  const preloads = (PANEL_CHUNKS?.[chunkKey] || []).map((href) => `<link rel="modulepreload" href="${href}">`).join('');
  const bootHint = `<script>window.__TD_TAB__=${JSON.stringify(tool)};</script>${preloads}`;
  iframe.srcdoc = panelHtml
    .replaceAll('https://tooldrawer.app', location.origin)
    .replace('<html ', '<html data-theme="dark" ')
    .replace('<head>', '<head>' + bootHint);
  return {
    tool,
    offer: initialOffer,
    iframe,
    ready,
    doc: () => iframe.contentDocument,
    destroy() { destroyed = true; removeEventListener('message', onMessage); iframe.srcdoc = ''; },
  };
}
