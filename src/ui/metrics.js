// Optional, first-party events. No DOM text, filenames, raw exceptions, URLs,
// tool arguments, media or user identifiers. A panel opts in for this view only.
import { directoryBuild } from "../edition.js";

const key = "td-metrics-v1";
let panel = false,
  tool = "home",
  client = "other",
  visit,
  device;
let queue = [],
  timer,
  errors = 0,
  capabilities;
const runs = new Map(), workflows = new Map();
function flush() {
  clearTimeout(timer);
  timer = null;
  if (!queue.length) return;
  const events = queue;
  queue = [];
  try {
    if (!panel && localStorage.getItem(key) !== "on") return;
    fetch(panel ? "https://tooldrawer.app/api/events" : "/api/events", {
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(events),
      redirect: "error",
    }).catch(() => {});
  } catch {
    /* Offline, unsupported or blocked by the host. */
  }
}

function enable(on) {
  clearTimeout(timer);
  timer = visit = null;
  queue = [];
  runs.clear();
  workflows.clear();
  if (!on) {
    if (!panel) try { sessionStorage.removeItem(key); } catch {}
    return;
  }
  try {
    visit = crypto.randomUUID();
    if (!panel) {
      let prior;
      try { prior = JSON.parse(sessionStorage.getItem(key)); } catch {}
      if (
        typeof prior?.id === "string" &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(prior.id) &&
        Date.now() >= prior.time &&
        Date.now() - prior.time < 1800000
      )
        visit = prior.id;
      try { sessionStorage.setItem(key, JSON.stringify({ id: visit, time: Date.now() })); } catch {}
    }
    const ua = navigator.userAgent;
    const match = /Edg(?:A|iOS)?\/(\d+)/.exec(ua) || /(?:Firefox|FxiOS|Chrome|CriOS|Version)\/(\d+)/.exec(ua);
    const band = (n) => (n ? Math.max(1, Math.min(16, 2 ** Math.ceil(Math.log2(n)))) : 0);
    device = {
      browser: /Edg(?:A|iOS)?\//.test(ua)
        ? "edge"
        : /Firefox|FxiOS/.test(ua)
          ? "firefox"
          : /Chrome|CriOS/.test(ua)
            ? "chrome"
            : /Safari/.test(ua)
              ? "safari"
              : "other",
      major: Math.min(9999, Number(match?.[1]) || 0),
      platform: /Android/.test(ua)
        ? "android"
        : /iPhone|iPad|iPod/.test(ua)
          ? "ios"
          : /Mac/.test(ua)
            ? "mac"
            : /Windows/.test(ua)
              ? "windows"
              : /Linux/.test(ua)
                ? "linux"
                : "other",
      ram: band(navigator.deviceMemory),
      cores: band(navigator.hardwareConcurrency),
      gpu: !!navigator.gpu,
      isolated: !!self.crossOriginIsolated,
      worker: !!self.Worker,
      touch: navigator.maxTouchPoints > 0,
      saveData: !!navigator.connection?.saveData,
      width: Math.min(12, Math.ceil(innerWidth / 200)),
    };
  } catch {
    visit = null;
  }
}

export function metric(event, action, data = {}) {
  if (!visit) return;
  try {
    queue.push({
      tool,
      client,
      ...device,
      ...data,
      id: crypto.randomUUID(),
      visit,
      event,
      action,
      surface: panel ? "panel" : "web",
      edition: directoryBuild ? "focused" : "full",
    });
    if (queue.length >= 8 || event === "run_started") flush();
    else timer ??= setTimeout(flush, 450);
  } catch {
    /* Reporting is best effort. */
  }
}

export function startMetrics(page, embedded = false) {
  panel = typeof __SITE_BUILD__ === "undefined" && embedded;
  if (!panel) {
    const sync = () => {
      try {
        enable(localStorage.getItem(key) === "on");
      } catch {
        enable(false);
      }
    };
    sync();
    window.addEventListener("storage", (e) => {
      if (!e.key || e.key === key) sync();
    });
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) sync();
    });
  }
  window.addEventListener("pagehide", flush);
  for (const event of ["error", "unhandledrejection"])
    window.addEventListener(event, () => {
      if (visit && errors++ < 3) metric("issue", event === "error" ? "script" : "promise");
    });
  metric("page_viewed", page);
}

export function offerPanelMetrics(settings) {
  if (typeof __SITE_BUILD__ !== "undefined" || !panel) return;
  const label = document.createElement("label");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = !!visit;
  box.onchange = () => {
    enable(box.checked);
    metric("page_viewed", "panel");
    if (capabilities) metric("host", "connected", capabilities);
  };
  label.append(
    box,
    " Share tool use, device capabilities, timing and error categories with ToolDrawer, PostHog and Sentry for this panel. No files or chat content.",
  );
  settings.append(label);
}

export function opened(id, action) {
  tool = id;
  metric("tool_opened", action);
}

export function connected(name, caps) {
  if (typeof __SITE_BUILD__ !== "undefined") return;
  if (typeof name !== "string") name = "";
  client =
    ["claude", "openai", "grok", "cursor", "codex"].find((c) => name.toLowerCase().includes(c)) ||
    (/chatgpt/i.test(name) ? "openai" : "other");
  capabilities = { download: !!caps?.downloadFile, share: !!caps?.updateModelContext };
  metric("host", "connected", capabilities);
}

export function begin(id, action, data = {}) {
  if (!visit) return () => {};
  const active = visit;
  let run;
  try {
    run = crypto.randomUUID();
  } catch {
    return () => {};
  }
  runs.set(id, run);
  if (action !== "step" || !workflows.has(id)) workflows.set(id, run);
  data = { ...data, workflow: workflows.get(id) };
  const start = performance.now();
  metric("run_started", action, { ...data, tool: id, run });
  let done = false;
  return (result, info = {}, err) => {
    if (done || active !== visit) return;
    done = true;
    const problem =
      !err ? undefined :
      ({
        __proto__: null,
        AbortError: "abort",
        QuotaExceededError: "quota",
        SecurityError: "security",
        TimeoutError: "timeout",
        VoiceFrameTimeout: "timeout",
        CompileError: "compile",
        NetworkError: "network",
        EncodingError: "encoding",
        NotAllowedError: "permission",
      }[err.name] ||
        "unknown");
    metric("run_finished", result, {
      ...data,
      ...info,
      tool: id,
      run,
      problem,
      ms: Math.round(performance.now() - start),
    });
  };
}

export function outcome(event) {
  const id = tool,
    run = runs.get(id),
    workflow = workflows.get(id),
    active = visit;
  return (action, data) => {
    if (active === visit) metric(event, action, { tool: id, run, workflow, ...data });
  };
}
