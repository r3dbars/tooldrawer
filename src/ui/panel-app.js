// Minimal same-origin MCP Apps client used only by website demo panels
// (homepage chat examples and /compare-apps) talking to our own bridge.js / host.client.js.
// External MCP hosts use directory-app.js (UI_HTML and DIRECTORY_HTML), which
// matches the @modelcontextprotocol/ext-apps App. watchPanel below serves both clients.
const EVENTS = {
  "ui/notifications/tool-input": "toolinput",
  "ui/notifications/tool-result": "toolresult",
  "ui/notifications/tool-cancelled": "toolcancelled",
  "ui/notifications/host-context-changed": "hostcontextchanged",
};

// Pin the host origin from its first message (the ui/initialize reply), then
// address replies to it and ignore other origins. Opaque origins ("null", which
// custom schemes also serialize to) cannot be addressed, so they keep "*".
function postTarget(origin) {
  if (typeof origin !== "string" || origin === "null") return "*";
  try { return new URL(origin).origin === origin ? origin : "*"; } catch { return "*"; }
}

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
    window.parent.postMessage({ jsonrpc: "2.0", ...msg }, postTarget(this._origin));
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
      if (this._origin === undefined) this._origin = event.origin;
      else if (event.origin !== this._origin) return;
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

// ---- Panel lifecycle telemetry ----
// src/ui/embedded.js calls watchPanel for every chat panel, with either this
// App or the ext-apps App. It only observes: it never changes what the panel
// does or when. Every report goes through the injected metrics helpers, which
// apply the consent model. A panel mounts and shakes hands before card
// diagnostics or detailed reports can start, so the first lifecycle events
// are kept in memory and replayed once to each view that starts reporting.
// Only fixed labels and numbers are kept: no host payloads, names or text.
const LIFECYCLE = new Set(["mount", "mode", "handshake_start", "handshake_ok", "handshake_failed", "handshake_timeout", "ticket"]);
const SOFT_TIMEOUT_MS = 10000;
const QUIET_MS = 5000;

const isTimeout = err => err?.code === "REQUEST_TIMEOUT" || err?.code === -32001 ||
  /timed? ?out|timeout/i.test(String(err?.message ?? ""));

export function watchPanel(app, api = {}, env = globalThis) {
  const { panelEvent, reportError, onDiagnostic, diagnosticSummary, hostApp, canCompile } = api;
  // embedded.js passes host-input.js reportHostError, which adds the host
  // reason (host_timeout, host_unsupported) to the original error.
  const reportHost = api.reportHostError ?? ((err, data) => reportError?.("host", err, data));
  const safe = fn => (...args) => { try { return fn(...args); } catch {} };
  const clock = () => { try { return env.performance?.now?.() ?? 0; } catch { return 0; } };
  // Milliseconds since navigation start, which is how long the panel has been alive.
  const sinceStart = () => Math.max(0, Math.round(clock()));
  const visitNow = () => {
    try {
      const summary = diagnosticSummary?.();
      return summary && summary.reporting !== "off" ? summary.visit : undefined;
    } catch {}
  };

  const history = [];
  let mode = "standalone";
  try {
    if (env.self !== env.top) mode = canCompile?.() === false ? "restricted" : "full";
  } catch {}

  const emit = safe((action, fields = {}) => {
    const visit = visitNow(), data = { mode, ms: sinceStart(), ...fields };
    panelEvent?.(action, data);
    if (LIFECYCLE.has(action) && history.length < 16) history.push({ action, fields: data, visit });
  });

  // Replay the early lifecycle into a view that starts after it happened.
  // metrics.js logs "page_viewed" each time reporting starts or stops.
  let replayed;
  safe(onDiagnostic ?? (() => {}))(safe(entry => {
    if (entry?.event !== "page_viewed") return;
    const visit = visitNow();
    if (!visit || visit === replayed) return;
    replayed = visit;
    for (const item of history) {
      if (item.visit === visit) continue;
      item.visit = visit;
      // The host name is known by now. Let metrics fill in the current label.
      const { host_app, ...fields } = item.fields;
      panelEvent?.(item.action, fields);
    }
  }));

  emit("mount");
  emit("mode");

  // The host-reported name, ahead of metrics.connected(), which runs after this.
  const host = () => {
    try {
      return hostApp?.({
        clientName: app.getHostVersion?.()?.name ?? "",
        ua: env.navigator?.userAgent ?? "",
        origin: env.location?.origin ?? "",
        protocol: env.location?.protocol ?? "",
        embedded: mode !== "standalone",
      });
    } catch {}
  };

  // A signed reporting ticket can arrive in the resource, in a tool result or in
  // legacy widget globals. Record only that one arrived, once ({on:true}), and
  // that none had arrived when the handshake finished ({on:false}), once.
  let ticket = false, missing = false;
  const sawTicket = safe(value => {
    if (ticket || typeof value !== "string" || !value) return;
    ticket = true;
    emit("ticket", { on: true });
  });
  const ticketMissing = safe(() => {
    if (ticket || missing) return;
    missing = true;
    emit("ticket", { on: false });
  });
  const globalsTicket = globals => globals?.toolOutput?._meta?.["tooldrawer/report"] ?? globals?.toolResponseMetadata?.["tooldrawer/report"];
  const metaTicket = () => env.document?.querySelector?.('meta[name="td-panel-ticket"]')?.content;

  // At most one event per quiet period, plus one trailing event, and a hard cap.
  const coalesce = (action, max) => {
    let last = -Infinity, timer, count = 0;
    const fire = safe(() => {
      timer = undefined;
      if (count >= max) return;
      count++;
      last = clock();
      emit(action);
    });
    const request = safe(() => {
      if (count >= max || timer !== undefined) return;
      const wait = last + QUIET_MS - clock();
      if (wait <= 0) fire();
      else timer = env.setTimeout?.(fire, wait);
    });
    request.cancel = safe(() => { if (timer !== undefined) env.clearTimeout?.(timer); timer = undefined; count = max; });
    return request;
  };
  const resized = coalesce("resize", 12);
  const themed = coalesce("theme", 6);
  let theme, display, width;
  try { width = env.innerWidth; } catch {}

  const contextChanged = safe(ctx => {
    if (typeof ctx?.theme === "string" && ctx.theme !== theme) {
      if (theme !== undefined) themed();
      theme = ctx.theme;
    }
    if (typeof ctx?.displayMode === "string" && ctx.displayMode !== display) {
      if (display !== undefined) resized();
      display = ctx.displayMode;
    }
  });

  try {
    app.addEventListener?.("hostcontextchanged", contextChanged);
    app.addEventListener?.("toolresult", safe(result => { if (!result?.isError) sawTicket(result?._meta?.["tooldrawer/report"]); }));
    env.addEventListener?.("openai:set_globals", safe(event => sawTicket(globalsTicket(event?.detail?.globals))));
    // Only width changes: the height follows our own content.
    env.addEventListener?.("resize", safe(() => {
      if (env.innerWidth === width) return;
      width = env.innerWidth;
      resized();
    }), { passive: true });
  } catch {}

  // Report SDK transport and protocol errors (SdkError, ProtocolError) without
  // replacing a handler someone else set.
  try {
    const previous = app.onerror;
    app.onerror = function (err) {
      try { reportError?.("host", err); } catch {}
      if (typeof previous === "function") return previous.call(this, err);
    };
  } catch {}

  // Time the handshake. The original promise goes back to the caller unchanged.
  try {
    const connect = app.connect;
    if (typeof connect === "function") app.connect = function (...args) {
      const start = clock();
      let settled = false, late = false;
      const took = () => Math.round(clock() - start);
      emit("handshake_start");
      const soft = env.setTimeout?.(safe(() => {
        if (settled) return;
        late = true;
        emit("handshake_timeout", { handshake_ms: took() });
      }), SOFT_TIMEOUT_MS);
      const failed = safe(err => {
        settled = true;
        env.clearTimeout?.(soft);
        const action = isTimeout(err) ? "handshake_timeout" : "handshake_failed";
        if (!(late && action === "handshake_timeout")) emit(action, { handshake_ms: took() });
        reportHost(err, { ms: took() });
      });
      const succeeded = safe(() => {
        settled = true;
        env.clearTimeout?.(soft);
        const ctx = app.getHostContext?.();
        theme = typeof ctx?.theme === "string" ? ctx.theme : theme;
        display = typeof ctx?.displayMode === "string" ? ctx.displayMode : display;
        emit("handshake_ok", { handshake_ms: took(), host_app: host() });
        sawTicket(metaTicket() ?? globalsTicket(env.openai));
        ticketMissing();
      });
      let promise;
      try {
        promise = connect.apply(this, args);
      } catch (err) {
        failed(err);
        throw err;
      }
      Promise.resolve(promise).then(succeeded, failed);
      return promise;
    };
  } catch {}

  // Teardown: the host's request, or the page going away, whichever comes first.
  let ended = false;
  const end = safe(() => {
    if (ended) return;
    ended = true;
    resized.cancel();
    themed.cancel();
    emit("teardown");
  });
  try {
    let proto, current;
    for (let o = Object.getPrototypeOf(app); o && !proto; o = Object.getPrototypeOf(o))
      proto = Object.getOwnPropertyDescriptor(o, "onteardown");
    if (!Object.getOwnPropertyDescriptor(app, "onteardown")) Object.defineProperty(app, "onteardown", {
      configurable: true,
      enumerable: true,
      get() { return proto?.get ? proto.get.call(this) : current; },
      set(fn) {
        current = typeof fn === "function" ? function (...args) { end(); return fn.apply(this, args); } : fn;
        if (proto?.set) proto.set.call(this, current);
      },
    });
  } catch {}
  try { env.addEventListener?.("pagehide", end); } catch {}

  return { mode, end };
}
