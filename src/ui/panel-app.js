// Minimal same-origin MCP Apps client used only by website demo panels
// (homepage chat examples and /compare-apps) talking to our own bridge.js / host.client.js.
// External MCP hosts continue using @modelcontextprotocol/ext-apps (UI_HTML)
// and directory-app.js (DIRECTORY_HTML).
const EVENTS = {
  "ui/notifications/tool-input": "toolinput",
  "ui/notifications/tool-result": "toolresult",
  "ui/notifications/tool-cancelled": "toolcancelled",
  "ui/notifications/host-context-changed": "hostcontextchanged",
};

export class App {
  constructor(appInfo, appCapabilities = {}, options = { autoResize: true }) {
    this._info = appInfo;
    this._caps = appCapabilities;
    this._opts = options;
    this._id = 0;
    this._pending = new Map();
    this._listeners = new Map();
  }
  getHostCapabilities() { return this._hostCaps; }
  getHostVersion() { return this._hostInfo; }
  getHostContext() { return this._hostCtx; }
  addEventListener(name, fn) {
    let set = this._listeners.get(name);
    if (!set) this._listeners.set(name, set = new Set());
    set.add(fn);
  }
  removeEventListener(name, fn) {
    this._listeners.get(name)?.delete(fn);
  }
  _emit(name, params) {
    if (name === "hostcontextchanged") this._hostCtx = { ...this._hostCtx, ...params };
    this["on" + name]?.(params);
    const set = this._listeners.get(name);
    if (set) for (const fn of [...set]) fn(params);
  }
  _post(msg) {
    window.parent.postMessage({ jsonrpc: "2.0", ...msg }, "*");
  }
  _req(method, params, options) {
    return new Promise((resolve, reject) => {
      if (options?.signal?.aborted) return reject(options.signal.reason || new Error("Aborted"));
      const id = this._id++;
      const cleanup = () => {
        clearTimeout(timer);
        this._pending.delete(id);
        options?.signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        cleanup();
        this._post({ method: "notifications/cancelled", params: { requestId: id, reason: "Aborted" } });
        reject(options.signal.reason || new Error("Aborted"));
      };
      const timer = setTimeout(() => {
        cleanup();
        const err = new Error("Request timed out");
        err.code = -32001;
        reject(err);
      }, options?.timeout ?? 60000);
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      this._pending.set(id, (err, res) => {
        cleanup();
        if (err) reject(err);
        else resolve(res);
      });
      this._post({ id, method, params });
    });
  }
  updateModelContext(params, options) { return this._req("ui/update-model-context", params, options); }
  openLink(params, options) { return this._req("ui/open-link", params, options); }
  downloadFile(params, options) { return this._req("ui/download-file", params, options); }
  sendSizeChanged(params) { this._post({ method: "ui/notifications/size-changed", params }); }
  setupSizeChangedNotifications() {
    let pending = false, lastW = 0, lastH = 0;
    const measure = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const root = document.documentElement, prev = root.style.height;
        root.style.height = "max-content";
        const h = Math.ceil(root.getBoundingClientRect().height);
        root.style.height = prev;
        const w = Math.ceil(window.innerWidth);
        if (w !== lastW || h !== lastH) {
          lastW = w;
          lastH = h;
          this.sendSizeChanged({ width: w, height: h });
        }
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(document.documentElement);
    ro.observe(document.body);
    return () => ro.disconnect();
  }
  async connect() {
    this._onMessage = (event) => {
      if (event.source !== window.parent) return;
      const msg = event.data;
      if (!msg || msg.jsonrpc !== "2.0") return;
      if (msg.id != null && !msg.method) {
        const done = this._pending.get(Number(msg.id));
        if (!done) return;
        if (msg.error) done(Object.assign(new Error(msg.error.message || "Error"), { code: msg.error.code }));
        else done(null, msg.result);
        return;
      }
      if (msg.id != null && msg.method) {
        if (msg.method === "ping") this._post({ id: msg.id, result: {} });
        else if (msg.method === "ui/resource-teardown") {
          Promise.resolve(this.onteardown?.(msg.params || {}) ?? {}).then(
            result => this._post({ id: msg.id, result }),
            () => this._post({ id: msg.id, result: {} }),
          );
        }
        return;
      }
      const ev = EVENTS[msg.method];
      if (ev) this._emit(ev, msg.params || {});
    };
    window.addEventListener("message", this._onMessage);
    const res = await this._req("ui/initialize", {
      appCapabilities: this._caps,
      appInfo: this._info,
      protocolVersion: "2026-01-26",
    });
    this._hostCaps = res?.hostCapabilities;
    this._hostInfo = res?.hostInfo;
    this._hostCtx = res?.hostContext;
    this._post({ method: "ui/notifications/initialized" });
    if (this._opts?.autoResize) this._stopResize = this.setupSizeChangedNotifications();
  }
  close() {
    if (this._onMessage) window.removeEventListener("message", this._onMessage);
    this._stopResize?.();
  }
}
