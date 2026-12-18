// Both chat resources (the full app and the focused directory) talk to their
// chat host through this App in place of the @modelcontextprotocol/ext-apps
// App (2.0.4). It implements the part of that App the ToolDrawer frame uses with the same messages, ids,
// timeouts, validation and results, without bundling the SDK protocol layer
// and its schema library. tests/directory-app.test.mjs runs both Apps side by
// side over the same host traffic and compares everything they do.

// ---------- Validation with the SDK schemas' semantics ----------
// A schema is { r(value) -> [output, issues], i: optin, o: optout }.
const OPT = "optional";
const DEF = "defaulted";
const issue = (message, path = []) => [{ path, message }];
const prefix = (key, issues) => issues.map(i => ({ ...i, path: [key, ...i.path] }));
const isObject = v => typeof v === "object" && v !== null && !Array.isArray(v);
function isPlainObject(o) {
  if (!isObject(o)) return false;
  const ctor = o.constructor;
  if (ctor === undefined || typeof ctor !== "function") return true;
  const prot = ctor.prototype;
  if (!isObject(prot)) return false;
  return Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf");
}
const typed = (name, test) => ({ r: v => [v, test(v) ? [] : issue(`Invalid input: expected ${name}`)] });
const str = typed("string", v => typeof v === "string");
const num = typed("number", v => typeof v === "number" && Number.isFinite(v));
const bool = typed("boolean", v => typeof v === "boolean");
const undef = typed("undefined", v => v === undefined);
const unknown = { r: v => [v, []] };
const check = (base, test, message) => ({
  r: v => {
    const [out, issues] = base.r(v);
    return issues.length || test(out) ? [out, issues] : [out, issue(message)];
  },
});
const int = check(num, Number.isSafeInteger, "Invalid input: expected int");
const oneOf = (...values) => {
  const set = new Set(values);
  return { r: v => [v, set.has(v) ? [] : issue("Invalid option")], values: set };
};
const opt = inner => ({ r: v => v === undefined ? [v, []] : inner.r(v), i: OPT, o: OPT });
const withDefault = (inner, make) => ({
  r: v => {
    if (v === undefined) return [make(), []];
    const [out, issues] = inner.r(v);
    return [out === undefined ? make() : out, issues];
  },
  i: DEF,
});
// .catch(undefined) over an optional schema.
const orUndefined = inner => ({ r: v => { const [out, issues] = inner.r(v); return issues.length ? [undefined, []] : [out, []]; }, i: OPT, o: inner.o });
function union(...options) {
  return {
    r(v) {
      for (const option of options) {
        const result = option.r(v);
        if (!result[1].length) return result;
      }
      return [v, issue("Invalid input")];
    },
    i: options.some(o => o.i === DEF) ? DEF : options.some(o => o.i !== undefined) ? OPT : undefined,
    o: options.some(o => o.o === OPT) ? OPT : undefined,
  };
}
const array = element => ({
  r(v) {
    if (!Array.isArray(v)) return [v, issue("Invalid input: expected array")];
    const out = Array(v.length);
    const issues = [];
    for (let i = 0; i < v.length; i++) {
      const [item, errs] = element.r(v[i]);
      if (errs.length) issues.push(...prefix(i, errs));
      out[i] = item;
    }
    return [out, issues];
  },
});
// mode: undefined strips unknown keys, "loose" keeps them, "strict" rejects them.
function object(shape, mode) {
  const keys = Object.keys(shape);
  const keySet = new Set(keys);
  return {
    shape,
    r(input) {
      if (!isObject(input)) return [input, issue("Invalid input: expected object")];
      const out = {};
      const issues = [];
      const put = (key, [value, errs], optin, optout) => {
        const present = key in input;
        if (!present && optout === OPT && optin === OPT) return;
        if (errs.length) {
          if (optin !== undefined && optout === OPT && !present) return;
          issues.push(...prefix(key, errs));
        }
        if (!present && optin === undefined) {
          if (!errs.length) issues.push(...issue("Invalid input: expected nonoptional", [key]));
          return;
        }
        if (value === undefined) {
          if (present || (optin === DEF && optout !== OPT)) out[key] = undefined;
        } else out[key] = value;
      };
      for (const key of keys) {
        if (key === "__proto__") continue;
        const field = shape[key];
        put(key, field.r(input[key]), field.i, field.o);
      }
      if (mode) {
        const unrecognized = [];
        for (const key in input) {
          if (keySet.has(key) || key === "__proto__") {
            if (key === "__proto__" && mode === "strict") unrecognized.push(key);
            continue;
          }
          if (mode === "strict") unrecognized.push(key);
          else put(key, [input[key], []]);
        }
        if (unrecognized.length) issues.push({ path: [], message: "Unrecognized key(s) in object: " + unrecognized.join(", ") });
      }
      return [out, issues];
    },
  };
}
const extend = (base, shape, mode) => object({ ...base.shape, ...shape }, mode);
// Record with string keys.
const record = value => ({
  r(input) {
    if (!isPlainObject(input)) return [input, issue("Invalid input: expected record")];
    const out = {};
    const issues = [];
    for (const key of Reflect.ownKeys(input)) {
      if (key === "__proto__" || !Object.prototype.propertyIsEnumerable.call(input, key)) continue;
      if (typeof key !== "string") {
        issues.push(...issue("Invalid key in record", [key]));
        continue;
      }
      const [v, errs] = value.r(input[key]);
      if (errs.length) issues.push(...prefix(key, errs));
      out[key] = v;
    }
    return [out, issues];
  },
});
// Record whose key schema lists every allowed key: each listed key is written,
// and any other key is rejected.
const exhaustiveRecord = (keys, value) => ({
  r(input) {
    if (!isPlainObject(input)) return [input, issue("Invalid input: expected record")];
    const out = {};
    const issues = [];
    for (const key of keys) {
      const [v, errs] = value.r(input[key]);
      if (errs.length) issues.push(...prefix(key, errs));
      out[key] = v;
    }
    const unrecognized = [];
    for (const key in input) if (!keys.has(key)) unrecognized.push(key);
    if (unrecognized.length) issues.push({ path: [], message: "Unrecognized key(s) in object: " + unrecognized.join(", ") });
    return [out, issues];
  },
});
function merge(a, b) {
  if (a === b) return [true, a];
  if (a instanceof Date && b instanceof Date && +a === +b) return [true, a];
  if (isPlainObject(a) && isPlainObject(b)) {
    const bKeys = Object.keys(b);
    const out = { ...a, ...b };
    if (Object.prototype.hasOwnProperty.call(out, "__proto__")) delete out.__proto__;
    for (const key of Object.keys(a).filter(k => bKeys.includes(k))) {
      if (key === "__proto__") continue;
      const [ok, value] = merge(a[key], b[key]);
      if (!ok) return [false];
      out[key] = value;
    }
    return [true, out];
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return [false];
    const out = [];
    for (let i = 0; i < a.length; i++) {
      const [ok, value] = merge(a[i], b[i]);
      if (!ok) return [false];
      out.push(value);
    }
    return [true, out];
  }
  return [false];
}
// Intersection of schemas that never report unrecognized keys.
const both = (left, right) => ({
  r(v) {
    const [l, le] = left.r(v);
    const [r, re] = right.r(v);
    const issues = [...le, ...re];
    const [ok, value] = merge(l, r);
    if (!ok) {
      if (issues.length) return [v, issues];
      throw new Error("Unmergable intersection");
    }
    return [value, issues];
  },
});
let jsonValue;
const lazyJson = { r: v => jsonValue.r(v) };
jsonValue = union(str, num, bool, oneOf(null), record(lazyJson), array(lazyJson));

const base64 = check(str, v => { try { atob(v); return true; } catch { return false; } }, "Invalid Base64 string");
const datetime = /^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))T(?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|([+-](?:[01]\d|2[0-3]):[0-5]\d)))$/;

// MCP core schemas.
const requestId = union(str, int);
const requestMeta = object({
  progressToken: opt(requestId),
  "io.modelcontextprotocol/related-task": opt(object({ taskId: str })),
}, "loose");
const metaParams = object({ _meta: opt(requestMeta) }, "loose");
const icon = object({ src: str, mimeType: opt(str), sizes: opt(array(str)), theme: opt(oneOf("light", "dark")) });
const baseMetadata = { name: str, title: opt(str), icons: opt(array(icon)) };
const implementation = object({ ...baseMetadata, version: str, websiteUrl: opt(str), description: opt(str) });
const resultMeta = object({ "io.modelcontextprotocol/serverInfo": orUndefined(opt(implementation)) }, "loose");
const result = object({ _meta: opt(resultMeta) }, "loose");
const jsonrpc = oneOf("2.0");
const rpcRequest = object({ jsonrpc, id: requestId, method: str, params: opt(metaParams) }, "strict");
const rpcNotification = object({ jsonrpc, method: str, params: opt(metaParams) }, "strict");
const rpcResult = object({ jsonrpc, id: requestId, result }, "strict");
const rpcError = object({ jsonrpc, id: opt(requestId), error: object({ code: int, message: str, data: opt(unknown) }) }, "strict");
const rpcMessage = union(rpcRequest, rpcNotification, rpcResult, rpcError);
const emptyResult = extend(result, {}, "strict");
const metaRecord = opt(record(unknown));
const annotations = object({
  audience: opt(array(oneOf("user", "assistant"))),
  priority: opt(check(check(num, v => v >= 0, "Too small"), v => v <= 1, "Too big")),
  lastModified: opt(check(str, v => datetime.test(v), "Invalid ISO datetime")),
});
const resourceContents = { uri: str, mimeType: opt(str), _meta: metaRecord };
const contentBlock = union(
  object({ type: oneOf("text"), text: str, annotations: opt(annotations), _meta: metaRecord }),
  object({ type: oneOf("image"), data: base64, mimeType: str, annotations: opt(annotations), _meta: metaRecord }),
  object({ type: oneOf("audio"), data: base64, mimeType: str, annotations: opt(annotations), _meta: metaRecord }),
  object({
    ...baseMetadata, uri: str, description: opt(str), mimeType: opt(str), size: opt(num),
    annotations: opt(annotations), _meta: opt(object({}, "loose")), type: oneOf("resource_link"),
  }),
  object({
    type: oneOf("resource"),
    resource: union(object({ ...resourceContents, text: str }), object({ ...resourceContents, blob: base64 })),
    annotations: opt(annotations), _meta: metaRecord,
  }),
);
const callToolResult = extend(result, {
  content: withDefault(array(contentBlock), () => []),
  structuredContent: opt(unknown),
  isError: opt(bool),
}, "loose");
const tool = object({
  ...baseMetadata,
  description: opt(str),
  inputSchema: object({ type: oneOf("object"), properties: opt(record(jsonValue)), required: opt(array(str)) }, "loose"),
  outputSchema: opt(object({ $schema: opt(str) }, "loose")),
  annotations: opt(object({
    title: opt(str), readOnlyHint: opt(bool), destructiveHint: opt(bool), idempotentHint: opt(bool), openWorldHint: opt(bool),
  })),
  execution: opt(object({ taskSupport: opt(oneOf("required", "optional", "forbidden")) })),
  _meta: metaRecord,
});

// MCP Apps schemas.
const empty = object({});
const isErrorResult = object({ isError: opt(bool) }, "loose");
const styleKeys = new Set([
  ...["primary", "secondary", "tertiary", "inverse", "ghost", "info", "danger", "success", "warning", "disabled"].map(n => "--color-background-" + n),
  ...["primary", "secondary", "tertiary", "inverse", "ghost", "info", "danger", "success", "warning", "disabled"].map(n => "--color-text-" + n),
  ...["primary", "secondary", "tertiary", "inverse", "ghost", "info", "danger", "success", "warning", "disabled"].map(n => "--color-border-" + n),
  ...["primary", "secondary", "inverse", "info", "danger", "success", "warning"].map(n => "--color-ring-" + n),
  "--font-sans", "--font-mono",
  ...["normal", "medium", "semibold", "bold"].map(n => "--font-weight-" + n),
  ...["xs", "sm", "md", "lg"].map(n => `--font-text-${n}-size`),
  ...["xs", "sm", "md", "lg", "xl", "2xl", "3xl"].map(n => `--font-heading-${n}-size`),
  ...["xs", "sm", "md", "lg"].map(n => `--font-text-${n}-line-height`),
  ...["xs", "sm", "md", "lg", "xl", "2xl", "3xl"].map(n => `--font-heading-${n}-line-height`),
  ...["xs", "sm", "md", "lg", "xl", "full"].map(n => "--border-radius-" + n),
  "--border-width-regular",
  ...["hairline", "sm", "md", "lg"].map(n => "--shadow-" + n),
]);
const modalities = object(Object.fromEntries(
  ["text", "image", "audio", "resource", "resourceLink", "structuredContent"].map(k => [k, opt(empty)])));
const strings = opt(array(str));
const hostCapabilities = object({
  experimental: opt(record(record(unknown))),
  openLinks: opt(empty),
  downloadFile: opt(empty),
  serverTools: opt(object({ listChanged: opt(bool) })),
  serverResources: opt(object({ listChanged: opt(bool) })),
  logging: opt(empty),
  sandbox: opt(object({
    permissions: opt(object({ camera: opt(empty), microphone: opt(empty), geolocation: opt(empty), clipboardWrite: opt(empty) })),
    csp: opt(object({ connectDomains: strings, resourceDomains: strings, frameDomains: strings, baseUriDomains: strings })),
  })),
  updateModelContext: opt(modalities),
  message: opt(modalities),
  sampling: opt(object({ tools: opt(empty) })),
});
const displayMode = oneOf("inline", "fullscreen", "pip");
const maybeNumber = opt(union(num, undef));
const hostContext = object({
  toolInfo: opt(object({ id: opt(requestId), tool })),
  theme: opt(oneOf("light", "dark")),
  styles: opt(object({ variables: opt(exhaustiveRecord(styleKeys, union(str, undef))), css: opt(object({ fonts: opt(str) })) })),
  displayMode: opt(displayMode),
  availableDisplayModes: opt(array(displayMode)),
  containerDimensions: opt(both(
    union(object({ height: num }), object({ maxHeight: maybeNumber })),
    union(object({ width: num }), object({ maxWidth: maybeNumber })),
  )),
  locale: opt(str),
  timeZone: opt(str),
  userAgent: opt(str),
  platform: opt(oneOf("web", "desktop", "mobile")),
  deviceCapabilities: opt(object({ touch: opt(bool), hover: opt(bool) })),
  safeAreaInsets: opt(object({ top: num, right: num, bottom: num, left: num })),
}, "loose");
const initializeResult = object({ protocolVersion: str, hostInfo: implementation, hostCapabilities, hostContext }, "loose");
const notificationParams = {
  "ui/notifications/tool-input": object({ arguments: opt(record(unknown)) }),
  "ui/notifications/tool-input-partial": object({ arguments: opt(record(unknown)) }),
  "ui/notifications/tool-result": callToolResult,
  "ui/notifications/tool-cancelled": object({ reason: opt(str) }),
  "ui/notifications/host-context-changed": hostContext,
};
const events = {
  toolinput: "ui/notifications/tool-input",
  toolinputpartial: "ui/notifications/tool-input-partial",
  toolresult: "ui/notifications/tool-result",
  toolcancelled: "ui/notifications/tool-cancelled",
  hostcontextchanged: "ui/notifications/host-context-changed",
};
const ONE_SHOT = new Set(["toolinput", "toolinputpartial", "toolresult", "toolcancelled"]);
const cancelledNotification = object({ method: oneOf("notifications/cancelled"), params: object({ _meta: opt(requestMeta), requestId: opt(requestId), reason: opt(str) }) });
const progressNotification = object({ method: oneOf("notifications/progress"), params: object({
  _meta: opt(requestMeta), progress: num, total: opt(num), message: opt(str), progressToken: requestId,
}) });
const RESERVED_META = ["io.modelcontextprotocol/protocolVersion", "io.modelcontextprotocol/clientInfo",
  "io.modelcontextprotocol/clientCapabilities", "io.modelcontextprotocol/logLevel"];

const describe = issues => issues.map(i => i.path.length ? i.path.join(".") + ": " + i.message : i.message).join(", ");
// Standard Schema validation: synchronous issues, but resolved asynchronously.
async function validate(schema, value) {
  const [out, issues] = await schema.r(value);
  return issues.length ? { success: false, error: describe(issues) } : { success: true, data: out };
}
const parse = (schema, value) => schema.r(value)[1].length === 0;

// ---------- Errors ----------
class SdkError extends Error {
  constructor(code, message, data, options) {
    super(message, options);
    this.code = code;
    this.data = data;
    this.name = "SdkError";
  }
}
class ProtocolError extends Error {
  constructor(code, message, data) {
    super(message);
    this.code = code;
    this.data = data;
    this.name = "ProtocolError";
  }
  static fromError(code, message, data) {
    if ((code === -32602 || code === -32002) && typeof data?.uri === "string" && (code === -32002 || Object.keys(data).length === 1))
      return new ProtocolError(-32602, message, { uri: data.uri });
    return new ProtocolError(code, message, data);
  }
}

// ---------- App ----------
export class App {
  _transport;
  _requestMessageId = 0;
  _requestHandlers = new Map();
  _notificationHandlers = new Map();
  _responseHandlers = new Map();
  _progressHandlers = new Map();
  _timeoutInfo = new Map();
  _requestHandlerAbortControllers = new Map();
  _registeredEvents = new Set();
  _slots = new Map();
  _everHadListener = new Set();
  _initializedSent = false;
  onclose;
  onerror;

  constructor(appInfo, appCapabilities = {}, options = { autoResize: true }) {
    this._appInfo = appInfo;
    this._appCapabilities = appCapabilities;
    this.options = options;
    // Spec notifications only reach handlers that report through onerror.
    this._notificationHandlers.set("notifications/cancelled", async notification => {
      const [value, issues] = cancelledNotification.r(notification);
      if (issues.length) throw new Error(describe(issues));
      const id = value.params.requestId;
      if (id !== undefined) this._requestHandlerAbortControllers.get(id)?.abort(value.params.reason);
    });
    this._notificationHandlers.set("notifications/progress", async notification => {
      const [value, issues] = progressNotification.r(notification);
      if (issues.length) throw new Error(describe(issues));
      const handler = this._progressHandlers.get(Number(value.params.progressToken));
      if (!handler) return this._onerror(new Error(`Received a progress notification for an unknown token: ${JSON.stringify(value)}`));
    });
    this._requestHandlers.set("ping", async request => {
      console.log("Received ping:", request.params?._meta === undefined ? (request.params ? {} : undefined) : { _meta: requestMeta.r(request.params._meta)[0] });
      return {};
    });
    this.setEventHandler("hostcontextchanged", undefined);
  }

  get transport() { return this._transport; }
  getHostCapabilities() { return this._hostCapabilities; }
  getHostVersion() { return this._hostInfo; }
  getHostContext() { return this._hostContext; }

  // Event slots dispatch to one on* handler, then to listeners.
  _slot(name) {
    let slot = this._slots.get(name);
    if (!slot) this._slots.set(name, slot = { listeners: [] });
    return slot;
  }
  _assertHandlerTiming(name) {
    if (!ONE_SHOT.has(name) || this._everHadListener.has(name)) return;
    this._everHadListener.add(name);
    if (!this._initializedSent) return;
    const message = `[ext-apps] "${String(name)}" handler registered after connect() completed the ui/initialize handshake. The host may have already sent this notification. Register handlers before calling app.connect().`;
    if (this.options?.strict) throw Error(message);
    console.warn(message);
  }
  _ensureEventSlot(name) {
    if (this._registeredEvents.has(name)) return;
    const method = events[name];
    if (!method) throw Error(`Unknown event: ${String(name)}`);
    const schema = notificationParams[method];
    this._notificationHandlers.set(method, async notification => {
      const parsed = await validate(schema, { ...notification.params });
      if (!parsed.success) throw new ProtocolError(-32602, `Invalid params for notification ${method}: ${parsed.error}`);
      if (name === "hostcontextchanged") this._hostContext = { ...this._hostContext, ...parsed.data };
      const slot = this._slots.get(name);
      if (!slot) return;
      slot.onHandler?.(parsed.data);
      for (const listener of [...slot.listeners]) listener(parsed.data);
    });
    this._registeredEvents.add(name);
  }
  setEventHandler(name, handler) {
    if (handler) this._assertHandlerTiming(name);
    this._ensureEventSlot(name);
    const slot = this._slot(name);
    if (slot.onHandler && handler)
      console.warn(`[MCP Apps] on${String(name)} handler replaced. Use addEventListener("${String(name)}", …) to add multiple listeners without replacing.`);
    slot.onHandler = handler;
  }
  getEventHandler(name) { return this._slots.get(name)?.onHandler; }
  addEventListener(name, listener) {
    this._assertHandlerTiming(name);
    this._ensureEventSlot(name);
    this._slot(name).listeners.push(listener);
  }
  removeEventListener(name, listener) {
    const slot = this._slots.get(name);
    if (!slot) return;
    const i = slot.listeners.indexOf(listener);
    if (i !== -1) slot.listeners.splice(i, 1);
  }
  get ontoolinput() { return this.getEventHandler("toolinput"); }
  set ontoolinput(handler) { this.setEventHandler("toolinput", handler); }
  get ontoolinputpartial() { return this.getEventHandler("toolinputpartial"); }
  set ontoolinputpartial(handler) { this.setEventHandler("toolinputpartial", handler); }
  get ontoolresult() { return this.getEventHandler("toolresult"); }
  set ontoolresult(handler) { this.setEventHandler("toolresult", handler); }
  get ontoolcancelled() { return this.getEventHandler("toolcancelled"); }
  set ontoolcancelled(handler) { this.setEventHandler("toolcancelled", handler); }
  get onhostcontextchanged() { return this.getEventHandler("hostcontextchanged"); }
  set onhostcontextchanged(handler) { this.setEventHandler("hostcontextchanged", handler); }
  get onteardown() { return this._onteardown; }
  set onteardown(handler) {
    if (this._onteardown && handler) console.warn("[MCP Apps] onteardown handler replaced. Previous handler will no longer be called.");
    this._onteardown = handler;
    this._requestHandlers.set("ui/resource-teardown", async (request, ctx) => {
      const parsed = await validate(empty, { ...request.params });
      if (!parsed.success) throw new ProtocolError(-32602, `Invalid params for ui/resource-teardown: ${parsed.error}`);
      if (!this._onteardown) throw Error("No onteardown handler set");
      return this._onteardown(parsed.data, ctx);
    });
  }

  _assertInitialized(name) {
    if (this._initializedSent) return;
    const message = `[ext-apps] App.${name}() called before connect() completed the ui/initialize handshake. Await app.connect() before calling this method, or move data loading to an ontoolresult handler.`;
    if (this.options?.strict) throw Error(message);
    console.warn(`${message}. This will throw in a future release.`);
  }
  updateModelContext(params, options) {
    this._assertInitialized("updateModelContext");
    return this.request({ method: "ui/update-model-context", params }, emptyResult, options);
  }
  openLink(params, options) {
    this._assertInitialized("openLink");
    return this.request({ method: "ui/open-link", params }, isErrorResult, options);
  }
  sendOpenLink = this.openLink;
  downloadFile(params, options) {
    this._assertInitialized("downloadFile");
    return this.request({ method: "ui/download-file", params }, isErrorResult, options);
  }
  sendSizeChanged(params) {
    return this.notification({ method: "ui/notifications/size-changed", params });
  }
  setupSizeChangedNotifications() {
    let pending = false, lastWidth = 0, lastHeight = 0;
    const measure = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        pending = false;
        const root = document.documentElement, height = root.style.height;
        root.style.height = "max-content";
        const h = Math.ceil(root.getBoundingClientRect().height);
        root.style.height = height;
        const w = Math.ceil(window.innerWidth);
        if (w !== lastWidth || h !== lastHeight) {
          lastWidth = w;
          lastHeight = h;
          this.sendSizeChanged({ width: w, height: h });
        }
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.documentElement);
    observer.observe(document.body);
    return () => observer.disconnect();
  }

  async connect(transport = new PostMessageTransport(window.parent, window.parent), options) {
    if (this._transport) throw Error("App is already connected. Call close() before connecting again.");
    this._initializedSent = false;
    try {
      this._transport = transport;
      const onclose = transport.onclose;
      transport.onclose = () => { try { onclose?.(); } finally { this._onclose(); } };
      const onerror = transport.onerror;
      transport.onerror = error => { onerror?.(error); this._onerror(error); };
      const onmessage = transport.onmessage;
      transport.onmessage = (message, extra) => {
        onmessage?.(message, extra);
        if (parse(rpcResult, message) || parse(rpcError, message)) this._onresponse(message);
        else if (parse(rpcRequest, message)) this._onrequest(message);
        else if (parse(rpcNotification, message)) this._onnotification(message);
        else this._onerror(new Error(`Unknown message type: ${JSON.stringify(message)}`));
      };
      await transport.start();
      const result = await this.request({
        method: "ui/initialize",
        params: { appCapabilities: this._appCapabilities, appInfo: this._appInfo, protocolVersion: "2026-01-26" },
      }, initializeResult, options);
      if (result === undefined) throw Error(`Server sent invalid initialize result: ${result}`);
      this._hostCapabilities = result.hostCapabilities;
      this._hostInfo = result.hostInfo;
      this._hostContext = result.hostContext;
      await this.notification({ method: "ui/notifications/initialized" });
      this._initializedSent = true;
      if (this.options?.autoResize) this.setupSizeChangedNotifications();
    } catch (error) {
      this.close();
      throw error;
    }
  }
  async close() {
    await this._transport?.close();
  }
  _onclose() {
    const responseHandlers = this._responseHandlers;
    this._responseHandlers = new Map();
    this._progressHandlers.clear();
    for (const info of this._timeoutInfo.values()) clearTimeout(info.timeoutId);
    this._timeoutInfo.clear();
    const controllers = this._requestHandlerAbortControllers;
    this._requestHandlerAbortControllers = new Map();
    const error = new SdkError("CONNECTION_CLOSED", "Connection closed");
    this._transport = undefined;
    try {
      this.onclose?.();
    } finally {
      for (const handler of responseHandlers.values()) handler(error);
      for (const controller of controllers.values()) controller.abort(error);
    }
  }
  _onerror(error) {
    this.onerror?.(error);
  }
  _onnotification(notification) {
    const handler = this._notificationHandlers.get(notification.method);
    if (handler === undefined) return;
    Promise.resolve().then(() => handler(lift(notification, "notification"))).then(undefined,
      error => this._onerror(new Error(`Uncaught error in notification handler: ${error}`)));
  }
  _onrequest(raw) {
    const request = lift(raw, "request");
    const transport = this._transport;
    const sendError = (code, message) => {
      transport?.send({ jsonrpc: "2.0", id: request.id, error: { code, message } })
        .catch(error => this._onerror(new Error(`Failed to send an error response: ${error}`)));
    };
    const handler = this._requestHandlers.get(request.method);
    if (handler === undefined) return sendError(-32601, "Method not found");
    const abortController = new AbortController();
    this._requestHandlerAbortControllers.set(request.id, abortController);
    const ctx = {
      sessionId: transport?.sessionId,
      mcpReq: { id: request.id, method: request.method, _meta: request.params?._meta, signal: abortController.signal },
    };
    Promise.resolve().then(() => handler(request, ctx)).then(async result => {
      if (abortController.signal.aborted) return;
      await transport?.send({ result, jsonrpc: "2.0", id: request.id });
    }, async error => {
      if (abortController.signal.aborted) return;
      const code = Number.isSafeInteger(error.code) ? error.code : -32603;
      await transport?.send({
        jsonrpc: "2.0", id: request.id,
        error: { code: code === -32002 ? -32602 : code, message: error.message ?? "Internal error", ...error.data !== undefined && { data: error.data } },
      });
    }).catch(error => this._onerror(new Error(`Failed to send response: ${error}`))).finally(() => {
      if (this._requestHandlerAbortControllers.get(request.id) === abortController)
        this._requestHandlerAbortControllers.delete(request.id);
    });
  }
  _onresponse(response) {
    const id = Number(response.id);
    const handler = this._responseHandlers.get(id);
    if (handler === undefined) return this._onerror(new Error(`Received a response for an unknown message ID: ${JSON.stringify(response)}`));
    this._responseHandlers.delete(id);
    this._cleanupTimeout(id);
    this._progressHandlers.delete(id);
    if (parse(rpcResult, response)) handler(response);
    else handler(ProtocolError.fromError(response.error.code, response.error.message, response.error.data));
  }
  _cleanupTimeout(id) {
    const info = this._timeoutInfo.get(id);
    if (info) {
      clearTimeout(info.timeoutId);
      this._timeoutInfo.delete(id);
    }
  }
  request(request, schema, options) {
    let onAbort, cleanupId;
    return new Promise((resolve, reject) => {
      if (!this._transport) return reject(new Error("Not connected"));
      if (options?.signal?.aborted) {
        const reason = options.signal.reason;
        throw reason instanceof SdkError ? reason : new SdkError("REQUEST_TIMEOUT", String(reason));
      }
      const id = cleanupId = this._requestMessageId++;
      const message = { ...request, jsonrpc: "2.0", id };
      let received = false;
      const cancel = reason => {
        if (received) return;
        this._progressHandlers.delete(id);
        this._sendNotification({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: String(reason) } })
          .catch(error => this._onerror(new Error(`Failed to send cancellation: ${error}`)));
        reject(reason instanceof SdkError ? reason : new SdkError("REQUEST_TIMEOUT", String(reason)));
      };
      this._responseHandlers.set(id, response => {
        if (options?.signal?.aborted) return;
        received = true;
        if (response instanceof Error) return reject(response);
        let value = response.result;
        if (isObject(value) && "resultType" in value) {
          value = { ...value };
          delete value.resultType;
        }
        validate(schema, value).then(parsed => {
          if (parsed.success) resolve(parsed.data);
          else reject(new SdkError("INVALID_RESULT", `Invalid result for ${request.method}: ${parsed.error}`));
        }, reject);
      });
      onAbort = () => cancel(options?.signal?.reason);
      options?.signal?.addEventListener("abort", onAbort, { once: true });
      const timeout = options?.timeout ?? 60000;
      this._timeoutInfo.set(id, {
        timeoutId: setTimeout(() => cancel(new SdkError("REQUEST_TIMEOUT", "Request timed out", { timeout })), timeout),
      });
      this._transport.send(message).catch(error => {
        this._progressHandlers.delete(id);
        reject(error);
      });
    }).finally(() => {
      if (onAbort) options?.signal?.removeEventListener("abort", onAbort);
      if (cleanupId !== undefined) {
        this._responseHandlers.delete(cleanupId);
        this._cleanupTimeout(cleanupId);
      }
    });
  }
  async notification(notification) {
    if (!this._transport) throw new SdkError("NOT_CONNECTED", "Not connected");
    await this._sendNotification({ jsonrpc: "2.0", ...notification });
  }
  async _sendNotification(message) {
    return this._transport?.send(message);
  }
}

// Remove protocol-envelope metadata and retry fields before dispatch.
function lift(message, kind) {
  const params = message.params;
  if (!isObject(params)) return message;
  const meta = params._meta;
  const envelope = isObject(meta) ? RESERVED_META.filter(key => key in meta) : [];
  const retry = kind === "request" ? ["inputResponses", "requestState"].filter(key => key in params) : [];
  if (!envelope.length && !retry.length) return message;
  const next = { ...params };
  if (envelope.length) {
    const nextMeta = { ...meta };
    for (const key of envelope) delete nextMeta[key];
    if (Object.keys(nextMeta).length) next._meta = nextMeta;
    else delete next._meta;
  }
  for (const key of retry) delete next[key];
  return { ...message, params: next };
}

// The host's origin is learned from the first message its window sends (the
// ui/initialize reply) and then pinned: later messages must come from it and
// replies are addressed to it. Sandboxed hosts have an opaque origin ("null",
// also what custom schemes such as sand-mcp-app:// serialize to); postMessage
// cannot address one, so those keep "*" while the source window check stays.
export function postTarget(origin) {
  if (typeof origin !== "string" || origin === "null") return "*";
  try { return new URL(origin).origin === origin ? origin : "*"; } catch { return "*"; }
}

export class PostMessageTransport {
  constructor(eventTarget = window.parent, eventSource = window.parent) {
    this.eventTarget = eventTarget;
    this.eventSource = eventSource;
    this.origin = undefined;
    this.messageListener = event => {
      if (event.source !== this.eventSource) {
        console.debug("Ignoring message from unknown source", event);
        return;
      }
      if (this.origin === undefined) this.origin = event.origin;
      else if (event.origin !== this.origin) {
        console.debug("Ignoring message from unknown source", event);
        return;
      }
      const [data, issues] = rpcMessage.r(event.data);
      if (!issues.length) {
        this.onmessage?.(data);
      } else if (event.data?.jsonrpc !== "2.0") {
        console.debug("Ignoring non-JSON-RPC message", describe(issues), event);
      } else {
        console.error("Failed to parse message", describe(issues), event);
        this.onerror?.(Error("Invalid JSON-RPC message received: " + describe(issues)));
      }
    };
  }
  async start() {
    window.addEventListener("message", this.messageListener);
  }
  async send(message) {
    // Unlike the SDK, no payload logging here or on receipt: tool arguments
    // and results can hold the person's text.
    this.eventTarget.postMessage(message, postTarget(this.origin));
  }
  async close() {
    window.removeEventListener("message", this.messageListener);
    this.onclose?.();
  }
}

export const testing = { rpcMessage, rpcRequest, rpcNotification, rpcResult, rpcError, initializeResult, hostContext, hostCapabilities,
  callToolResult, emptyResult, isErrorResult, notificationParams, implementation, tool, contentBlock, cancelledNotification, progressNotification };
