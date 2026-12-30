// First-party events. No DOM text, filenames, raw exceptions, URLs,
// tool arguments, media or user identifiers. Detailed reports require opt-in.
import { closest } from "./closest.js";
import { searchPageTool } from "../search-paths.js";
import { directoryBuild } from "../edition.js";

import { heapPct, watchPressure } from "./pressure.js";
import { navType, runMarkers } from "./run-marker.js";
import { returnBand } from "./return-band.js";
import { errorFields, ERROR_STAGES, MODEL_STAGES, MODEL_IDS, PANEL_ACTIONS, PANEL_MODES, HOST_APPS, GPU_VENDORS, VOICE_IDS,
  BACKENDS, ASSET_KINDS, TRANSFER_KINDS, COMPACT_OUTCOMES, TTFV_STAGES, INPUT_KINDS, ERROR_CODES, ERROR_NAMES, FALLBACK_REASONS,
  ACTIVE_RUN_STAGES, ERROR_SITE_CODES, ERROR_SITES, classifyError } from "../telemetry/vocab.js";
import { CALL_LINKS, MODEL_REV_LABELS, MODEL_VARIANTS, REF_CATS, RUNTIMES, VIA_LABELS } from "../telemetry/vocab.js";
import { reportableTool, validRunFields } from "../telemetry/run-schema.js";
import { wasReported } from "../telemetry/reported.js";
import { CONTROL_SET } from "../telemetry/controls/index.js";
import { clientFamily } from "../telemetry/client.js";
import { hostApp, isWebview, osMajor } from "../telemetry/host-app.js";
import { BASIC_DATA, BASIC_DEVICE, BASIC_LINK_EVENTS, CALL_LINK_EVENTS, BASIC_OFF_KEY, basicEvent, privacySignal } from "../telemetry/basic.js";
import { entryFields, stripVia } from "../telemetry/entry.js";
import { validQaRun } from "../telemetry/qa-run.js";
import { TICKET_LIFETIME_MS, TICKET_RE } from "../telemetry/ticket-shape.js";
import { runEnded, resultSaved, latestOutcome, cancelOutcomes, OUTCOME_NOTICE } from "./run-outcome.js";

// Fixed error constructor names, the only capitalized strings basic events keep.
const ERROR_NAME_SET = new Set(ERROR_NAMES);
// How a website visit arrived: closed lists only, on page_viewed only.
const ENTRY_SETS = [["ref_cat", new Set(REF_CATS)], ["via", new Set(VIA_LABELS)]];

const key = "td-metrics-v1";
// Conditions that start with typeof __SITE_BUILD__ keep card-only code out of the website.
let panel = false,
  tool = "home",
  client = "other",
  visit,
  device;
let queue = [],
  timer,
  deferFlush = false,
  closeGen = 0,
  errors = 0,
  capabilities;
const pendingRetries = new Set();
let seq = 0, viewId, interactions, viewStart;
const activeRuns = new Map();
// Active runs by tool, for run_hidden, run_closed and the tab note that lets
// the next load report run_interrupted. Cards never touch web storage.
const live = new Map();
const markers = runMarkers({ storage: () => panel ? null : globalThis.sessionStorage });
const runs = new Map(), workflows = new Map();
// Runs that began bound to a server call: run ID -> that call's random ID.
// Basic reports send a call ID only when it matches here. Memory only.
const runCalls = new Map();
const observers = new Set(), failed = new Map(), artifacts = new WeakMap();
let binding, epoch, held, consented;
// A late refusal belongs to the ticket that sent the batch. Each audit run
// keeps its own loss count so it cannot surface on a normal card.
const ordinaryLoss = { count: 0 };
let loss = ordinaryLoss;
// Only needed after a card switches between audit runs or in/out of audit.
// A run's follow-up events must never borrow another cohort's signature.
let cohortRuns;
const ours = id => !cohortRuns || cohortRuns.has(id);
// The cohort each model load was first seen in. A load has no run of its own.
const loadCohorts = new Map();
function claim(id) {
  if (!cohortRuns) return;
  if (cohortRuns.size >= 128) cohortRuns.delete(cohortRuns.values().next().value);
  cohortRuns.add(id);
}
// Why the card's next run carries no call ID, as a CALL_LINKS label. Sent as
// `call_link` on a card's run_started, so unlinked runs can be told apart.
let unlinked = "no_result";
const CALL_LINK_SET = /* @__PURE__ */ new Set(CALL_LINKS);
// The device capability snapshot leads each visit's first run, so every run
// joins one (src/telemetry/capabilities.js registers the sender). Which visit
// already has one, so a visit that sent one on idle is not sent another.
let firstRunHook, snapshotVisit, discardWebCapabilities;
export function beforeFirstRun(fn, discardPending) {
  firstRunHook = typeof fn === "function" ? fn : undefined;
  discardWebCapabilities = typeof discardPending === "function" ? discardPending : undefined;
}
// Per-view send budgets, error dedupe, run context and the local-only log.
const spent = new Map(), recent = new Map(), context = {}, log = [], listeners = new Set();
let clientName = "", debug = false;
// Audit probes mark their reports so a page closing without the probe header
// still stays out of adoption counts. Set by ?td_probe=audit on the website, by
// browser automation on the production site, or by the collector's reply to a
// probe request. Kept for this tab only.
// A probe may also name its QA run (?td_qa_run= with ?td_probe=audit, or the
// collector's reply), so every later report joins that run. Only with the mark.
let probe = false, qaRun;
// True while this page holds a visit ID it minted itself (not one resumed from
// tab storage), so only a visit's first page view carries how it arrived.
let freshVisit = false;
function markProbe(run) {
  probe = true;
  if (validQaRun(run)) qaRun = run;
  if (!panel) try {
    sessionStorage.setItem("td-probe", "audit");
    if (qaRun) sessionStorage.setItem("td-qa-run", qaRun);
  } catch {}
}
const callLifetime = 30 * 60 * 1000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
let visitStart, lastSeen, webStarted = false;
const validTime = (time, now) => Number.isSafeInteger(time) && time > 0 && now >= time && now - time < 1800000;
function savedVisit() {
  try { return JSON.parse(sessionStorage.getItem(key)); } catch {}
}
function syncWeb({ initial = false, restored = false } = {}) {
  if (!webStarted || panel) return;
  try {
    const off = window.tdReportsBlocked || localStorage.getItem(BASIC_OFF_KEY) === "off";
    const on = !off && localStorage.getItem(key) === "on";
    const lite = !off && !on && !privacySignal();
    const generation = lite && localStorage.getItem(BASIC_OFF_KEY + "-generation");
    const next = on ? localStorage.getItem(key + "-epoch") : generation ? "basic-" + generation : "basic";
    if (visit && (on || lite) && basic === lite && epoch === next) {
      const now = Date.now();
      const prior = restored && savedVisit();
      if (validTime(visitStart, now) && now >= lastSeen && (!restored ||
          (prior?.id === visit && prior.time === visitStart && (prior.epoch ?? null) === next))) {
        lastSeen = now;
        return;
      }
    }
    if (!initial && !visit && !on && !lite) return;
    epoch = next;
    basic = lite;
    enable(on || lite, initial);
  } catch {
    basic = false;
    enable(false);
  }
}

// A queued batch (including a retry) belongs only to its original visit.
function consentCurrent() {
  if (typeof __SITE_BUILD__ === "undefined" && panel) {
    if (!visit) return false;
    if (!basic || !privacySignal()) return true;
    // Revoke the whole basic visit, including queued events and sleeping retries.
    // A browser signal is not a click on Off. Host outcomes follow the live signal.
    basic = false;
    enable(false);
    syncPanelControls();
    return false;
  }
  const active = visit;
  syncWeb();
  return !!active && active === visit;
}
export const reporting = id => !!visit && !basic && (!id || runs.has(id));

// Basic card diagnostics start when this card's first ticket arrives, just
// after the result that carried it is bound. A card that has not been turned
// off and sends no GPC or DNT signal keeps that binding, in memory, so basic
// run events can carry the server's random call ID. Off cards keep none.
const basicLink = () => !privacySignal() && (basic ? !!visit : !visit && !consented);
// The person's choice also stops card run outcomes: Card diagnostics turned
// off, or GPC or DNT. Reporting state (ticket, metrics on) does not matter.
let panelOff = false;
const outcomesBlocked = () => typeof __SITE_BUILD__ === "undefined" && panel && (privacySignal() || panelOff);

export function bindCall(id, call, accepted) {
  // Only the server's random call ID: a UUID, never anything else.
  const valid = typeof call === "string" && uuid.test(call);
  binding = panel && id && valid && (reporting() || basicLink())
    ? { id, call } : undefined;
  // A result for a tool with no usable call ID, or one bound while reports
  // were off. Dropping a binding without a tool says why with unlinkCall.
  if (id) unlinked = valid ? "reset" : "no_meta";
  else if (!binding) unlinked = "other";
  // Before the panel's first opt-in, keep only an accepted Voice result's random
  // call ID, in memory. Nothing is reported unless consent follows; then begin()
  // links the first Voice run to it.
  held = !reporting() && panel && !consented && !privacySignal() && accepted === true && id === "voice" && tool === id &&
    typeof call === "string" && uuid.test(call) ? { call, time: Date.now() } : undefined;
}

// Drop the card's call binding and say why (a CALL_LINKS label): the next run
// reports it as call_link. A held Voice result is dropped too.
export function unlinkCall(reason) {
  bindCall();
  unlinked = CALL_LINK_SET.has(reason) ? reason : "other";
}

export function rememberArtifact(take) {
  if (visit && runs.has("voice")) artifacts.set(take, { visit, run: runs.get("voice") });
}

export function restoreArtifact(take) {
  const saved = artifacts.get(take);
  if (visit && saved?.visit === visit) {
    runs.set("voice", saved.run);
    workflows.set("voice", saved.run);
    outcome("artifact", "voice")("restored");
  } else {
    runs.delete("voice");
    workflows.delete("voice");
  }
}

// Some embedded views expose getRandomValues but lack the secure-context UUID API.
function newId() {
  if (typeof __SITE_BUILD__ !== "undefined" || typeof crypto.randomUUID === "function")
    return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

let panelTicket, panelTicketAt = 0, hadTicket = false, collectorBlocked = false;
let diagnosticButton, diagnosticStatus, diagnosticHeading;
let basic = false, openedAction;
const rejectedTickets = new Set();

function clearFlushTimer() {
  clearTimeout(timer);
  timer = null;
}

function cancelRetries(reason = "cancel", ticketOnly) {
  for (const entry of [...pendingRetries]) {
    if (ticketOnly !== undefined && entry.ticket !== ticketOnly) continue;
    entry.cancel(reason);
  }
}

function flushRetries(closing = false) {
  for (const entry of [...pendingRetries]) try { entry.flush(closing); } catch {}
}

function waitRetry(ms, ticket, onFlush) {
  return new Promise(resolve => {
    let done = false;
    const entry = {
      ticket,
      cancel(reason = "cancel") {
        if (done) return;
        done = true;
        clearTimeout(id);
        pendingRetries.delete(entry);
        resolve(reason);
      },
      flush(closing = false) {
        if (done) return;
        done = true;
        clearTimeout(id);
        pendingRetries.delete(entry);
        const result = onFlush();
        if (result && typeof result.then === "function") result.catch(() => {});
        resolve({ kind: "flush", result, closing });
      },
    };
    const id = setTimeout(() => {
      if (done) return;
      done = true;
      pendingRetries.delete(entry);
      resolve("timer");
    }, ms);
    pendingRetries.add(entry);
  });
}

function flushLifecycle(fn, closing = false) {
  const prev = deferFlush;
  deferFlush = true;
  try { fn(); } finally { deferFlush = prev; }
  flush(true, closing);
}

function countLost(events, record = loss) {
  for (const e of events) record.count += 1 + (e.missing_events || 0);
}

function rejectPanelTicket(value) {
  if (typeof value === "string" && value) {
    if (rejectedTickets.size >= 32) rejectedTickets.delete(rejectedTickets.values().next().value);
    rejectedTickets.add(value);
    cancelRetries("rejected", value);
  }
  if (panelTicket === value) {
    panelTicket = null;
    panelTicketAt = 0;
    clearFlushTimer();
    // Basic card diagnostics require a valid ticket. Drop unsent events so
    // they never fall back to the unsigned endpoint or resend a dead ticket.
    if (panel) { countLost(queue); queue = []; }
  }
}

function activePanelTicket() {
  if (typeof __SITE_BUILD__ !== "undefined" || !panel || !panelTicket) return false;
  if (Date.now() - panelTicketAt >= TICKET_LIFETIME_MS) {
    rejectPanelTicket(panelTicket);
    return false;
  }
  return panelTicket;
}

export const canGiveFeedback = id => reporting(id) && consentCurrent() && canSend();

const canSend = () => {
  if (collectorBlocked) return false;
  if (!panel) return true;
  if (basic || hadTicket) return !!activePanelTicket();
  return true;
};

// A native QA connector can select a test transfer without any custom headers.
// Only the collector can verify the signature and classify its reports.
export const testVoiceEarly = () => !!activePanelTicket() && panelTicket.includes(".audit.early.");
export const testVoiceParts = () => !!activePanelTicket() && panelTicket.includes(".audit.parts.");

export function acceptPanelTicket(value) {
  if (typeof value !== "string" || !TICKET_RE.test(value)) return;
  if (rejectedTickets.has(value)) return;
  const now = Date.now();
  const issued = Number(value.slice(0, 13));
  if (!Number.isFinite(issued) || now - issued >= TICKET_LIFETIME_MS) {
    rejectPanelTicket(value);
    if (panel && !hadTicket) {
      hadTicket = true;
      showDiagnostics(true);
    }
    return;
  }
  if (value === panelTicket) {
    showDiagnostics();
    return;
  }
  // Never downgrade an active newer ticket to an older one (e.g. cached meta).
  if (activePanelTicket() && issued < Number(panelTicket.slice(0, 13))) return;
  // Flush unsigned events under their original attribution before the first ticket too.
  flush();
  // A renewed audit ticket continues its own QA run's count, and no other's.
  const audit = value.includes(".audit."), run = audit ? /\.qa-([^.]+)\./.exec(value)?.[1] : undefined;
  // Before a first ticket, detailed reports were unsigned: ordinary, unless marked as a probe.
  const wasAudit = hadTicket ? loss !== ordinaryLoss : probe, wasRun = hadTicket ? loss.run : probe ? qaRun : undefined;
  if ((hadTicket || visit) && (audit !== wasAudit || run !== wasRun)) cohortRuns = new Set();
  if (!audit) loss = ordinaryLoss;
  else if (!run || loss.run !== run) loss = { count: 0, run };
  const firstValid = awaitingTicket;
  awaitingTicket = false;
  panelTicket = value;
  panelTicketAt = Math.min(now, issued);
  hadTicket = true;
  collectorBlocked = false;
  if (firstValid) {
    if (!visit && !panelOff && !privacySignal()) setPanelReporting(true, true);
    else syncPanelControls();
  }
  showDiagnostics();
}

function flush(keepalive = false, closing = false) {
  clearFlushTimer();
  if (closing) closeGen++;
  if (keepalive || closing) flushRetries(closing);
  if (!queue.length) return;
  const events = queue;
  queue = [];
  try {
    if (!consentCurrent()) return;
    if (!canSend()) { countLost(events); return; }
    // Only fixed ASCII labels, UUIDs and numbers reach this queue.
    const ticket = activePanelTicket();
    const ticketAt = ticket ? panelTicketAt : 0;
    if (typeof __SITE_BUILD__ === "undefined" && panel && (basic || hadTicket) && !ticket) { countLost(events); return; }
    const url = typeof __SITE_BUILD__ !== "undefined" || !panel ? "/api/events" :
      ticket ? "https://tooldrawer.app/api/panel-events" : "https://tooldrawer.app/api/events";
    const contentType = typeof __SITE_BUILD__ === "undefined" && ticket ? "text/plain" : "application/json";
    const ticketPrefix = typeof __SITE_BUILD__ === "undefined" && ticket ? '{"ticket":' + JSON.stringify(ticket) + ',"events":' : "";
    const limit = ticket ? 8192 - ticketPrefix.length - 1 : 8192;
    const ticketStillValid = () => typeof __SITE_BUILD__ !== "undefined" || !ticket || (!rejectedTickets.has(ticket) && Date.now() - ticketAt < TICKET_LIFETIME_MS);
    // Another tab can revoke consent between requests in a split web flush.
    do {
      const batch = events.splice(0, 8);
      // Allow 56 bytes for a probe and a 27-character QA run learned during backoff.
      let eventsJson = JSON.stringify(batch);
      while (batch.length > 1 && eventsJson.length + 56 * batch.length > limit) {
        events.unshift(batch.pop());
        eventsJson = JSON.stringify(batch);
      }
      const body = () => {
        if (probe) {
          for (const event of batch) {
            event.probe = "audit";
            event.qa_run ??= qaRun;
          }
          eventsJson = JSON.stringify(batch);
        }
        return ticket ? ticketPrefix + eventsJson + "}" : eventsJson;
      };
      const active = visit;
      const batchLoss = loss;
      // Keepalive is reserved for unload/hide flushes (pagehide / hidden).
      // Routine in-session fetches avoid Chromium's browser-process keepalive
      // loader quota and duplicate/ERR_ABORTED network log noise.
      const observe = response => {
        if ((!ticket || !ticket.includes(".audit.")) && response.headers?.get("X-ToolDrawer-Probe") === "audit")
          markProbe(response.headers.get("X-ToolDrawer-QA-Run"));
        return response;
      };
      const send = (bg) => fetch(url, {
        method: "POST",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        ...(bg ? { keepalive: true } : {}),
        headers: { "Content-Type": contentType },
        body: body(),
        redirect: "error",
      }).then(observe);
      // Retry explicit pre-ingest refusals. An ambiguous network failure
      // might already have reached the Worker, so never replay that batch.
      let counted = false;
      const failed = () => {
        if (!counted && active === visit) {
          counted = true;
          countLost(batch, batchLoss);
        }
      };
      // Drain every collector reply to EOF (never body.cancel(), which causes
      // Chromium to emit Network.loadingFailed / net::ERR_ABORTED, and never
      // leave a Cache-Control: no-store 202 body unconsumed in Blink's pipe).
      const drain = (r) => r?.arrayBuffer?.().catch(() => {});
      const gen = closeGen;
      let req;
      try {
        req = send(keepalive);
      } catch {
        failed();
        continue;
      }
      req.then(async response => {
        // A refusal before ingest is safe to resend: once soon, and once more
        // after the rate window has moved on if the collector is still busy.
        if (!closing) {
          for (const wait of [1500, 15000 + Math.random() * 5000]) {
            if (![429, 503].includes(response.status) || (wait > 1500 && response.status !== 429)) break;
            if (closeGen !== gen) break;
            await drain(response);
            if (active !== visit || !consentCurrent()) return;
            if (closeGen !== gen) break;
            if (collectorBlocked || !ticketStillValid()) { failed(); return; }
            const wake = await waitRetry(wait, ticket, () => {
              if (active !== visit || !consentCurrent()) return "abort";
              if (collectorBlocked || !ticketStillValid()) return "drop";
              try { return send(true); } catch { return "drop"; }
            });
            if (wake === "cancel" || active !== visit || !consentCurrent()) return;
            if (wake === "blocked" || wake === "rejected") { failed(); return; }
            if (wake && typeof wake === "object") {
              if (wake.result === "abort") return;
              if (wake.result === "drop") { failed(); return; }
              response = await wake.result;
              if (wake.closing || closeGen !== gen) break;
              continue;
            }
            if (collectorBlocked || !ticketStillValid()) { failed(); return; }
            response = await send(false);
          }
        }
        if (response.status === 401 || response.status === 403) {
          if (typeof __SITE_BUILD__ === "undefined" && ticket) rejectPanelTicket(ticket);
          else if (active === visit) {
            cancelRetries("blocked", false);
            if (!panelTicket) {
              collectorBlocked = true;
              clearFlushTimer();
              countLost(queue);
              queue = [];
            }
          }
          failed();
          await drain(response);
          return;
        }
        if (!response.ok) failed();
        else if (active === visit) {
          const raw = response.headers?.get("X-Accepted-Events")?.trim();
          if (raw && /^\d+$/.test(raw)) {
            const n = Number(raw);
            if (!n) failed();
            else if (n < batch.length) batchLoss.count += batch.length - n;
          }
        }
        await drain(response);
      }).catch(failed);
    } while (events.length && (panel || (events[0].visit === visit && consentCurrent())));
  } catch {
    /* Offline, unsupported or blocked by the host. */
  }
}

function readDevice() {
  const ua = navigator.userAgent;
  const match = /Edg(?:A|iOS)?\/(\d+)/.exec(ua) || /(?:Firefox|FxiOS|Chrome|CriOS|Version)\/(\d+)/.exec(ua);
  const band = (n) => (n ? Math.max(1, Math.min(16, 2 ** Math.ceil(Math.log2(n)))) : 0);
  return {
    ...(typeof __APP_BUILD__ !== "undefined" && {app_build:__APP_BUILD__}),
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
    device_class: /iPhone/.test(ua) ? "iphone" : /iPad/.test(ua) ? "ipad" :
      /Android/.test(ua) ? "android" : /Windows|Mac|Linux/.test(ua) ? "computer" : "other",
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
    host_app: currentHostApp(ua),
    os_major: osMajor(ua),
    webview: isWebview(ua),
  };
}

function currentHostApp(ua = globalThis.navigator?.userAgent) {
  try {
    return hostApp({ clientName, ua, origin: globalThis.location?.origin, protocol: globalThis.location?.protocol, embedded: panel });
  } catch {
    return panel ? "other" : "browser";
  }
}

// A worker or timer can keep its local load handle across consent changes.
// Give each handle a fresh wire ID in each subsequent reporting period.
let loadAliases;
function enable(on, resume = false) {
  if (visit || loadAliases) loadAliases = new Map();
  if (visit && !panel) markers.clear();
  clearFlushTimer();
  cancelRetries("cancel");
  visit = null;
  freshVisit = false;
  ordinaryLoss.count = loss.count = errors = seq = 0;
  collectorBlocked = false;
  if (!panel) {
    armed.clear();
    discardWebCapabilities?.();
  }
  activeRuns.clear();
  live.clear();
  queue = [];
  if (binding) unlinked = "reset";
  binding = undefined;
  if (!on) held = undefined;
  consented ||= on && !basic;
  for (const stop of observers) stop.cancel();
  observers.clear();
  failed.clear();
  spent.clear();
  recent.clear();
  runs.clear();
  runCalls.clear();
  cohortRuns = undefined;
  loadCohorts.clear();
  globalThis.document?.querySelectorAll?.(".td-feedback").forEach(el => el.remove());
  workflows.clear();
  if (!on) {
    if (!panel) try { sessionStorage.removeItem(key); } catch {}
    markers.clear();
    cancelOutcomes();
    return;
  }
  try {
    if (globalThis.document?.addEventListener)
      interactions ??= import("./interaction.js").then(m => m.install({ metric, reporting, control }))
        .catch(() => { interactions = undefined; });
    viewStart = performance.now();
    viewId = newId();
    visit = newId();
    freshVisit = true;
    if (!panel) {
      // Basic and detailed visits never share an ID.
      const scope = epoch;
      const prior = resume && savedVisit();
      lastSeen = visitStart = Date.now();
      if (typeof prior?.id === "string" && (prior.epoch ?? null) === scope && uuid.test(prior.id) &&
          validTime(prior.time, lastSeen)) {
        visit = prior.id;
        visitStart = prior.time;
        freshVisit = false;
      }
      try { sessionStorage.setItem(key, JSON.stringify({ id: visit, epoch: scope, time: visitStart })); } catch {}
    }
    device = readDevice();
  } catch {
    visit = null;
  }
}

// A name or filename stem can also look like a lowercase label.
function reportableValue(k, v) {
  if (k === "err_name") return ERROR_NAME_SET.has(v);
  if (k === "err_code") return ERROR_CODES.includes(v);
  if (k === "err_site") return ERROR_SITES.includes(v);
  return typeof v === "boolean" || Number.isFinite(v) || (typeof v === "string" && label.test(v));
}

export function metric(event, action, data = {}) {
  if (typeof event !== "string" || typeof action !== "string") return;
  if (event === "error") {
    // A breadcrumb can look like a valid lowercase label. Only keep known error fields.
    if (!ERROR_STAGES.includes(action)) return;
    const fields = clean(data, ERROR_KEYS);
    const { err_name, err_code, status, online } = data ?? {};
    if (ERROR_NAME_SET.has(err_name)) fields.err_name = err_name;
    if (ERROR_CODES.includes(err_code)) fields.err_code = err_code;
    if (Number.isInteger(status) && status >= 100 && status <= 599) fields.status = status;
    if (typeof online === "boolean") fields.online = online;
    data = fields;
  } else if (data && typeof data === "object" && Object.hasOwn(data, "err_msg")) {
    const { err_msg: _dropped, ...rest } = data;
    data = rest;
  }
  // The local log shows the same tool context (backend, load) that is sent.
  data = withToolContext(event, action, data);
  const sent = send(event, action, data);
  if (sent && event === "capability" && action === "snapshot") snapshotVisit = visit;
  record(event, action, data, sent);
}

// Queue one event. Returns whether it was queued for this consent period.
function send(event, action, data) {
  data = withToolContext(event, action, data);
  if (typeof __SITE_BUILD__ === "undefined" && panel && visit && data.load && !loadCohorts.has(data.load)) {
    if (loadCohorts.size >= 128) loadCohorts.delete(loadCohorts.keys().next().value);
    loadCohorts.set(data.load, cohortRuns);
  }
  if (!consentCurrent() || !canSend()) return false;
  try {
    if (typeof __SITE_BUILD__ === "undefined" && data.run && !ours(data.run)) return false;
    // A model load that began in another cohort ends there too. A run here
    // that used it says nothing about the load.
    if (typeof __SITE_BUILD__ === "undefined" && panel && data.load && loadCohorts.get(data.load) !== cohortRuns) {
      if (!data.run) return false;
      data = { ...data, load: undefined };
    }
    const eventTool = data.tool ?? tool;
    if (!reportableTool(eventTool, panel)) return false;
    // Every event carries its offset into the view, so a timeline needs no batch time.
    const elapsed_ms = Math.min(86400000, Math.max(0, Math.round(performance.now() - viewStart)));
    // An independent allowlist keeps new fields and interaction events opt-in.
    if (basic) {
      // The basic contract (src/telemetry/basic.js) picks fixed fields only.
      // Anything else, including new fields, stays in detailed reports.
      // Device facts come from readDevice only. A string must look like a
      // fixed label, so a stray name, path or sentence is dropped here too.
      if (!basicEvent(event, action)) return false;
      const fields = { basic: true, elapsed_ms };
      const keep = (k, v) => {
        if (reportableValue(k, v)) fields[k] = v;
      };
      for (const k of BASIC_DATA) keep(k, data[k]);
      // How the visit arrived: website page_viewed only, closed lists only.
      if (!panel && event === "page_viewed")
        for (const [k, set] of ENTRY_SETS) {
          const value = data[k];
          if (set.has(value)) fields[k] = value;
        }
      // The server's random call ID joins a card's run to its $mcp_tool_call.
      // Card run events only, and only in UUID form.
      if (typeof __SITE_BUILD__ === "undefined" && panel && BASIC_LINK_EVENTS.includes(event)) {
        const call = data.call_id;
        if (typeof call === "string" && uuid.test(call) && runCalls.get(data.run) === call)
          fields.call_id = call;
      }
      if (typeof __SITE_BUILD__ === "undefined" && panel && CALL_LINK_EVENTS.includes(event)) {
        const link = data.call_link;
        if (CALL_LINK_SET.has(link)) fields.call_link = link;
      }
      for (const k of BASIC_DEVICE) keep(k, device[k]);
      if (!fields.cores) delete fields.cores;
      if (!fields.ram) delete fields.ram;
      data = fields;
    } else {
      // Detailed reports keep the same shape rule for whatever a caller
      // passes: a lowercase field name, and a value that is a number, a flag,
      // a fixed label or an error constructor name. A
      // stray sentence, filename, link or object never leaves the page.
      const fields = {};
      for (const [k, v] of Object.entries({ ...device, ...data })) {
        if (!fieldName.test(k) || k === "err_msg") continue;
        if (reportableValue(k, v)) fields[k] = v;
      }
      data = { ...fields, elapsed_ms };
    }
    // Both filters made a fresh object. Use the exact tool we validated,
    // even if a caller supplied a getter that changes between reads.
    data.tool = eventTool;
    if (!validRunFields(event, action, data.stage, panel)) return false;
    if (Object.hasOwn(data, "backend")) {
      const backend = backendLabel(data.backend);
      if (backend) data.backend = backend;
      else delete data.backend;
    }
    // A fractional measurement or a long suspension must not lose the whole report.
    for (const key of Object.keys(data)) {
      if (key !== "ms" && !key.endsWith("_ms")) continue;
      if (typeof data[key] !== "number") delete data[key];
      else data[key] = Math.min(key === "blocked_ms" ? 600000 : 86400000, Math.max(0, Math.round(data[key])));
    }
    // The envelope follows the same rule: a mistaken event, action or tool
    // name is never sent, since it could carry content too.
    if (typeof event !== "string" || typeof action !== "string" || typeof (data.tool ?? tool) !== "string") return false;
    if (!label.test(event) || !(label.test(action) || CONTROL_SET.has(action)) || !label.test(data.tool ?? tool))
      return false;
    if (loadAliases && runId(data.load)) {
      if (!loadAliases.has(data.load)) {
        if (loadAliases.size >= 128) loadAliases.delete(loadAliases.keys().next().value);
        loadAliases.set(data.load, newId());
      }
      data = { ...data, load: loadAliases.get(data.load) };
    }
    const carry = Math.min(10000, loss.count);
    queue.push({
      tool,
      client,
      ...data,
      debug: debug || undefined,
      probe: probe ? "audit" : undefined,
      qa_run: probe && qaRun ? qaRun : undefined,
      missing_events: carry || undefined,
      view_id: viewId, seq: ++seq,
      id: newId(),
      visit,
      event,
      action,
      surface: panel ? "panel" : "web",
      edition: directoryBuild ? "focused" : "full",
    });
    loss.count -= carry;
    if (deferFlush) return true;
    if (queue.length >= 8 || event === "run_started" ||
        (event === "export" && ["timeout", "failed", "unsupported", "host_requested"].includes(action))) flush();
    else timer ??= setTimeout(() => flush(), 450);
    return true;
  } catch {
    /* Reporting is best effort. */
    return false;
  }
}

// ---- Local diagnostics log. In memory only: never persisted, never sent. ----

function record(event, action, data, sent) {
  try {
    const fields = {};
    for (const [k, v] of Object.entries(data || {}))
      if (typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 160)) fields[k] = v;
    const entry = { t: Math.round(performance.now()), event, action, fields, sent: !!sent };
    log.push(entry);
    if (log.length > 300) log.splice(0, log.length - 300);
    for (const fn of listeners) try { fn(entry); } catch {}
  } catch {}
}

export const diagnosticLog = () => log.slice();

export function onDiagnostic(fn) {
  if (typeof fn === "function") listeners.add(fn);
  return () => listeners.delete(fn);
}

export function diagnosticSummary() {
  syncWeb();
  let d = device;
  try { d ??= readDevice(); } catch { d = {}; }
  return {
    visit: visit ? visit.slice(0, 8) : undefined,
    view: visit && viewId ? viewId.slice(0, 8) : undefined,
    app_build: d.app_build,
    host_app: currentHostApp(),
    platform: d.platform,
    browser: d.browser,
    os_major: d.os_major,
    // Local only: the current tool's backend, else the last one any tool set.
    backend: toolContext.get(tool)?.backend ?? lastBackend,
    gpu_vendor: context.gpu_vendor,
    reporting: !visit ? "off" : basic ? "basic" : "detailed",
    debug,
  };
}

// ---- Bounded helpers for errors, model loading, controls and panel events. ----

const now = () => performance.now();
const spend = (k, max) => {
  const n = spent.get(k) || 0;
  if (n >= max) return false;
  spent.set(k, n + 1);
  return true;
};
const label = /^[a-z0-9][a-z0-9_-]{0,39}$/;
// A field name a report may carry (saveData is the one camelCase name).
// Never a name built from content: no spaces, dots, dashes or @.
const fieldName = /^[a-z][a-zA-Z0-9_]{0,39}$/;
const runId = v => typeof v === "string" && uuid.test(v);
const caps = {
  rate_pct: 200, position_s: 86400, jump_s: 86400, drag_ms: 86400000, chars: 1000000, chars_added: 1000000,
  chars_removed: 1000000, index: 100000, count: 1000000, ms: 86400000, handshake_ms: 86400000, bytes_mb: 1024,
  attempt: 10, load_ms: 86400000, fetch_ms: 86400000, verify_ms: 86400000, decode_ms: 86400000, session_ms: 86400000,
  first_infer_ms: 86400000,
};
const flags = new Set(["on", "drag", "cache", "fallback", "mirror_fallback"]);
const enums = {
  direction: ["forward", "backward"], mode: PANEL_MODES, host_app: HOST_APPS, gpu_vendor: GPU_VENDORS, model_id: MODEL_IDS,
  requested: ["auto", "fast", "small", "quick", "phonon", "recording"],
  model: ["device", "auto", "fast", "small", "quick", "phonon", "recording", "cached", "moonshine", "other"],
  asset: ASSET_KINDS, transfer: TRANSFER_KINDS, compact: COMPACT_OUTCOMES, fallback_reason: FALLBACK_REASONS,
  format: ["audio", "video", "image", "text", "application", "other"],
  err_site: ERROR_SITES, err_name: ERROR_NAMES, err_code: ERROR_CODES, execution: ["main"],
};
// Generated model labels: an unknown string still says a label was sent.
const modelLabelSets = { model_rev: MODEL_REV_LABELS, model_variant: MODEL_VARIANTS, runtime: RUNTIMES };
const LOAD_LABELS = Object.keys(modelLabelSets);

// Keep only allowlisted keys with the expected shape. Drops anything else.
function clean(data, keys) {
  const out = {};
  if (!data || typeof data !== "object") return out;
  for (const k of keys) {
    const v = data[k];
    if (v === undefined || v === null) continue;
    if (k in caps) { if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.min(caps[k], Math.max(0, Math.round(v))); }
    else if (flags.has(k)) { if (typeof v === "boolean") out[k] = v; }
    else if (k === "run" || k === "load") { if (runId(v)) out[k] = v; }
    else if (k in modelLabelSets) { if (typeof v === "string" && v) out[k] = modelLabelSets[k].includes(v) ? v : "other"; }
    else if (k === "backend") { const b = backendLabel(v); if (b) out[k] = b; }
    else if (k === "voice_id") { if (typeof v === "string") out[k] = VOICE_IDS.includes(v) ? v : "other"; }
    else if (k in enums) { if (enums[k].includes(v)) out[k] = v; }
    else if (typeof v === "string" && label.test(v)) out[k] = v;
  }
  return out;
}

function backendLabel(v) {
  if (typeof v !== "string" || !v) return undefined;
  v = v.toLowerCase();
  return v === "js" ? "javascript" : BACKENDS.includes(v) ? v : "other";
}

// Per-tool model context. One card or page can run several tools, so the
// backend and the latest model load belong to a tool, never to the page.
// gpu_vendor describes the device and stays page-wide.
const toolContext = new Map(), modelLoads = new Map();
let lastBackend;
function noteBackend(id, backend) {
  toolState(toolOf(id)).backend = lastBackend = backend;
}
// Events that name the tool's latest load when they do not carry their own.
const LOAD_EVENTS = new Set(["run_finished", "ttfv", "error"]);
const toolOf = id => typeof id === "string" && label.test(id) ? id : tool;
function toolState(id) {
  let state = toolContext.get(id);
  if (!state) {
    toolContext.set(id, state = {});
    if (toolContext.size > 64) toolContext.delete(toolContext.keys().next().value);
  }
  return state;
}

// A model_load event joins its load (a new one on `start`, or the open load of
// that tool and model) and updates the tool's context. Other events take the
// tool's backend, and run endings, first values and model errors its load.
// A helper model's load leaves the tool's context alone.
const helperLoads = new Set();
function withToolContext(event, action, data) {
  try {
    const state = toolState(toolOf(data?.tool));
    let out = data;
    if (event === "model_load" && helperLoads.has(data.load)) { /* Its timer already names the load. */ }
    else if (event === "model_load") {
      const key = toolOf(data.tool) + "|" + data.model_id;
      const load = runId(data.load) ? data.load : (action !== "start" && modelLoads.get(key)) || newId();
      modelLoads.set(key, load);
      if (modelLoads.size > 64) modelLoads.delete(modelLoads.keys().next().value);
      if (state.load !== load) {
        state.load = load;
        for (const k of LOAD_LABELS) delete state[k];
      }
      for (const k of LOAD_LABELS) if (data[k]) state[k] = data[k];
      if (backendLabel(data.backend)) noteBackend(data.tool, backendLabel(data.backend));
      if (data.load !== load) out = { ...data, load };
    } else {
      const fill = {};
      if (data.backend === undefined && state.backend) fill.backend = state.backend;
      if (data.load === undefined && state.load && LOAD_EVENTS.has(event) &&
          (event !== "error" || String(action).startsWith("model_"))) fill.load = state.load;
      if (Object.keys(fill).length) out = { ...fill, ...data };
    }
    if (out.gpu_vendor === undefined && context.gpu_vendor) out = { ...out, gpu_vendor: context.gpu_vendor };
    return out;
  } catch {
    return data;
  }
}

// The backend a tool's model runs on. `id` defaults to the current tool.
export function setBackend(backend, gpu_vendor, id) {
  try {
    const b = backendLabel(backend);
    if (b) noteBackend(id, b);
    if (gpu_vendor !== undefined) context.gpu_vendor = GPU_VENDORS.includes(gpu_vendor) ? gpu_vendor : "other";
  } catch {}
}

// An error names its load only. The load's labels are on its td_model_load
// events, which keeps eight full detailed errors under the 8 KiB batch.
const ERROR_KEYS = ["tool", "run", "model_id", "backend", "attempt", "fallback", "ms", "asset", "transfer", "format", "bytes_mb",
  "load", "err_site"];
// The last error each run reported and its code, so its run_finished names its cause.
const runErrors = new Map();

export function reportError(stage, err, data = {}) {
  try {
    if (!ERROR_STAGES.includes(stage)) stage = "ui";
    const local = errorFields(err, { detail: true });
    // A catch site names itself (err_site) and the code its failures get
    // when nothing in the error says why.
    const fields = clean(data, ERROR_KEYS);
    const site = fields.err_site;
    if (local.err_code === "unknown" && site && Object.hasOwn(ERROR_SITE_CODES, site)) local.err_code = ERROR_SITE_CODES[site];
    // An export can fail after the run ended. A pinned request with no
    // run must stay unlinked even if a new run has started since.
    const id = fields.tool ?? tool;
    const run = stage === "export" ? (Object.hasOwn(data, "run") ? undefined : runs.get(id)) : activeRuns.get(id)?.run;
    if (run && !fields.run) fields.run = run;
    // Collapse duplicates within one attempt. A quick retry and a fallback
    // that ends in failure each need their own error.
    const key = [stage, local.err_code, local.err_name, fields.tool ?? tool, fields.run, fields.fallback === true].join("|"), t = now();
    if (t - (recent.get(key) ?? -Infinity) < 2000) return;
    recent.set(key, t);
    if (recent.size > 100) recent.delete(recent.keys().next().value);
    // Neither a recovered fallback nor a later save failure ended the run.
    if (fields.run && !fields.fallback && stage !== "export") {
      runErrors.set(fields.run, [err, local.err_code]);
      if (runErrors.size > 64) runErrors.delete(runErrors.keys().next().value);
    }
    const online = globalThis.navigator?.onLine;
    if (typeof online === "boolean") fields.online = online;
    const { err_msg, ...bounded } = local;
    const out = withToolContext("error", stage, { ...fields, ...bounded });
    // Even a fixed code can accompany a filename or free text. Keep the message local.
    const sent = !!visit && spend("error", 25) && send("error", stage, out);
    record("error", stage, { ...out, ...(err_msg ? { err_msg } : {}) }, sent);
  } catch {}
}

const LOAD_KEYS = ["tool", "run", "backend", "attempt", "bytes_mb", "cache", "fallback", "asset", "transfer", "compact",
  "mirror_fallback", "fallback_reason"];
const CUMULATIVE = { verify_done: "verify_ms", decode_done: "decode_ms", session_created: "session_ms", first_infer: "first_infer_ms" };

// labels: model_rev, model_variant and runtime (see modelLabels in vocab.js).
// Every stage of one timer carries the same random `load` ID (timer.load). A
// timer for a later stage of an earlier load passes that load's ID. `helper`
// marks a small model a tool loads after its main one: the load is reported,
// but the tool's run and first value stay with the main model.
export function modelTimer(model_id, { backend, attempt, load, helper, ...labels } = {}) {
  const base = clean({ model_id: MODEL_IDS.includes(model_id) ? model_id : "other", backend, attempt, ...labels },
    ["model_id", "backend", "attempt", ...LOAD_LABELS]);
  try {
    base.load = runId(load) ? load : newId();
    if (helper) helperLoads.add(base.load);
    if (helperLoads.size > 64) helperLoads.delete(helperLoads.values().next().value);
  } catch {}
  const start = now(), totals = {};
  let last = start, fetchStart, state = "open";
  const emit = (stage, extra, more) => {
    const t = now();
    // A stage can settle the backend, attempt or file variant (a compact
    // Kokoro file is only known when the model is ready).
    Object.assign(base, clean(extra, ["backend", "attempt", ...LOAD_LABELS]));
    // A stage the caller timed itself (for example in a Worker) keeps that time.
    const own = typeof extra?.ms === "number" && Number.isFinite(extra.ms) && extra.ms >= 0;
    const fields = { ...clean(extra, LOAD_KEYS), ...base, ms: Math.min(86400000, Math.round(own ? extra.ms : t - last)) };
    if (stage === "fallback") Object.assign(fields, clean(extra, ["err_name", "err_code", "execution", "gpu_vendor"]));
    if (stage === "fetch_start") fetchStart = t;
    if (stage === "fetch_done") totals.fetch_ms = own ? fields.ms : Math.round(t - (fetchStart ?? start));
    else if (CUMULATIVE[stage]) totals[CUMULATIVE[stage]] = fields.ms;
    if (stage === "cache_hit" || stage === "cache_miss") totals.cache = stage === "cache_hit";
    if (["ready", "failed", "cancelled"].includes(stage)) totals.load_ms = Math.round(t - start);
    last = t;
    const out = withToolContext("model_load", stage, { ...fields, ...clean(totals, Object.keys(totals)), ...more });
    if (!helper) noteLoad(stage, out);
    const sent = !!visit && spend("model_load", 80) && send("model_load", stage, out);
    record("model_load", stage, out, sent);
  };
  // After ready only first_infer may follow; after failed or cancelled nothing does.
  const mark = (stage, extra) => {
    try {
      if (!MODEL_STAGES.includes(stage) || stage === "failed") return;
      if (state === "closed" || (state === "ready" && stage !== "first_infer")) return;
      if (stage === "ready" || stage === "cancelled") state = stage === "ready" ? "ready" : "closed";
      else if (state === "ready") state = "closed";
      emit(stage, extra);
    } catch {}
  };
  return {
    mark,
    fail(err, errorStage = "model_fetch", extra) {
      try {
        if (state !== "open") return;
        state = "closed";
        const { err_name, err_code, status } = errorFields(err);
        emit("failed", extra, { err_name, err_code, ...(status ? { status } : {}) });
        reportError(errorStage, err, { ...clean(extra, ["tool", "run", "asset", "transfer", "bytes_mb", "fallback"]), ...base });
      } catch {}
    },
    done(extra) { mark("ready", extra); },
    load: base.load,
  };
}

const CONTROL_KEYS = ["tool", "on", "rate_pct", "position_s", "jump_s", "direction", "drag", "drag_ms", "voice_id",
  "requested", "model", "chars", "chars_added", "chars_removed", "index", "count", "run"];

export function control(id, data) {
  try {
    if (!CONTROL_SET.has(id)) return;
    const fields = clean(data, CONTROL_KEYS);
    const sent = reporting() && spend("control:" + id, 80) && spend("control", 400) && send("control", id, fields);
    record("control", id, fields, sent);
  } catch {}
}

export function panelEvent(action, data) {
  try {
    if (!PANEL_ACTIONS.includes(action)) return;
    const fields = clean(data, ["mode", "host_app", "handshake_ms", "backend", "gpu_vendor", "ms", "on"]);
    if (fields.backend) noteBackend(tool, fields.backend);
    if (fields.gpu_vendor) context.gpu_vendor = fields.gpu_vendor;
    if (!fields.host_app) fields.host_app = currentHostApp();
    const sent = !!visit && spend("panel", 60) && send("panel", action, fields);
    record("panel", action, fields, sent);
  } catch {}
}

// ---- Time to first value. One per input: the first useful result after a
// person gives input. A new input re-arms it. Only cards keep the clock
// across consent changes so diagnostics can start after a prefill.
// Only fixed labels and timings leave the page.

const armed = new Map(), readyModels = new Set();
const TTFV_KEYS = ["model_id", "backend", "cache", "transfer", "run"];
// A model load seen while an input waits for its first value: that input
// was not warm, and the load says whether the bytes came from cache.
function noteLoad(stage, out) {
  try {
    if (stage === "ready") readyModels.add(out.model_id);
    if (live.size) noteRun(out.tool ?? tool, { model_id: out.model_id, backend: out.backend,
      stage: stage === "ready" || stage === "first_infer" ? "infer" : LOAD_MARKS.has(stage) ? "load" : undefined }, out.run);
    if (!armed.size || !["start", "fetch_start", "fetch_done", "cache_hit", "cache_miss", "session_created", "ready"].includes(stage)) return;
    for (const entry of armed.values()) {
      entry.cold = true;
      entry.model_id ??= out.model_id;
      if (typeof out.cache === "boolean") entry.cache = out.cache;
      if (out.transfer) entry.transfer = out.transfer;
    }
  } catch {}
}

const toolLabel = id => typeof id === "string" && label.test(id) ? id : tool;

// ---- Runs that stop without run_finished. Fixed labels only. ----

const LOAD_MARKS = new Set(["start", "fetch_start", "fetch_done", "cache_hit", "cache_miss", "verify_done", "decode_done",
  "session_created", "fallback"]);
// Update an active run's stage, model or backend. A stage only moves later in ACTIVE_RUN_STAGES.
function noteRun(id, fields, run) {
  try {
    const r = live.get(id);
    if (!r || (run && r.run !== run)) return;
    let changed = false;
    const stage = fields.stage;
    if (ACTIVE_RUN_STAGES.indexOf(stage) > ACTIVE_RUN_STAGES.indexOf(r.stage)) {
      r.stage = stage;
      changed = true;
    }
    if (MODEL_IDS.includes(fields.model_id) && fields.model_id !== r.model_id) { r.model_id = fields.model_id; changed = true; }
    const backend = backendLabel(fields.backend);
    if (backend && backend !== r.backend) { r.backend = backend; changed = true; }
    if (changed) markers.note(id, r.run, { stage: r.stage, model_id: r.model_id, backend: r.backend });
  } catch {}
}

// The stage a tool's active run has reached (ACTIVE_RUN_STAGES): `work` until a
// model load or first value names a later one.
export const runReached = id => live.get(toolLabel(id))?.stage;

// The page was hidden (run_hidden) or is closing (run_closed) while runs are
// active. Once per run each. Basic and detailed, like run_finished.
function markRuns(event) {
  try {
    if (!live.size) return;
    const flag = event === "run_hidden" ? "hidden" : "closed";
    const heap_pct = heapPct();
    for (const [id, r] of live) {
      if (r[flag]) continue;
      r[flag] = true;
      markers.note(id, r.run, { [flag]: true, heap_pct });
      const fields = { tool: id, run: r.run, ms: Math.min(86400000, Math.max(0, Math.round(now() - r.start))),
        ...(r.model_id && { model_id: r.model_id }), ...(r.backend && { backend: r.backend }),
        ...(heap_pct !== undefined && { heap_pct }), ...(flag === "closed" && { hidden: !!r.hidden }) };
      if (visit && spend("run_mark", 40)) metric(event, r.stage, fields);
    }
  } catch {}
}

// The host app says it is closing this card (host-input.js). It may remove the
// frame without pagehide, so mark its active runs closed and send them now.
export function hostClosing() {
  try {
    if (!panel) return;
    flushLifecycle(() => markRuns("run_closed"), true);
  } catch {}
}

// A page restored from the back-forward cache keeps running its runs.
function reopenRuns() {
  if (!panel) for (const [id, r] of live) {
    if (r.resumeMarker) r.resumeMarker();
    else markers.note(id, r.run, { closed: false });
    r.resumeMarker = undefined;
  }
}

// On load, report runs from this visit that this tab left unfinished and
// unclosed: the page died without pagehide. Action: how this page loaded.
function recoverRuns() {
  try {
    if (panel) return;
    const found = markers.recover(visit);
    if (!visit || !found.length) return;
    const action = navType();
    for (const r of found) if (spend("run_mark", 40)) metric("run_interrupted", action, r);
  } catch {}
}

// A kept recording can outlive intervening file attempts. Restore only its
// own unfinished clock and, within the same visit, its own retry link.
export function rememberRetry(id) {
  const input = armed.get(id), failure = failed.get(id), active = visit;
  return () => {
    // A recording from an earlier web visit must not inherit a later file's clock or failure.
    const canRestore = panel || active === visit;
    if (canRestore && input?.consumed) return;
    if (canRestore && input) armed.set(id, input);
    else armed.delete(id);
    if (failure && active === visit) failed.set(id, failure);
    else failed.delete(id);
  };
}

// The person gave input to `id` (kind: INPUT_KINDS). keep: a retry of the
// same input keeps a clock that has not produced a value yet.
export function inputGiven(id, kind, { keep = false } = {}) {
  try {
    syncWeb();
    id = toolLabel(id);
    if (keep) {
      // A draft can already have delivered first words before a later chunk failed.
      const pending = armed.get(id);
      if (pending) pending.paused = false;
      return;
    }
    armed.set(id, { t: now(), kind: INPUT_KINDS.includes(kind) ? kind : "other", warmBefore: readyModels.size > 0 });
  } catch {}
}

// The first useful result is visible or audible. Emits one `ttfv` event for
// the armed input, then disarms. extra: warm, model_id, backend, cache,
// transfer, run. Without an explicit `warm`, a model load seen since the
// input means cold; no load but a model ready earlier in this page means warm.
export function firstValue(id, stage, extra = {}) {
  try {
    id = toolLabel(id);
    const entry = armed.get(id);
    if (!entry || entry.paused) return;
    const elapsed = () => Math.min(86400000, Math.max(0, Math.round(now() - entry.t)));
    // A saved retry can still hold this clock after it leaves the map.
    entry.consumed = true;
    armed.delete(id);
    noteRun(id, { stage: "output" });
    if (!TTFV_STAGES.includes(stage)) stage = "other";
    let fields = { tool: id, ...clean({ model_id: entry.model_id, cache: entry.cache, transfer: entry.transfer }, TTFV_KEYS), ...clean(extra, TTFV_KEYS) };
    const warm = typeof extra?.warm === "boolean" ? extra.warm : entry.cold ? false : entry.warmBefore ? true : undefined;
    if (warm !== undefined) fields.warm = warm;
    if (warm) delete fields.cache;
    fields.run ??= activeRuns.get(id)?.run ?? runs.get(id);
    if (!fields.run) delete fields.run;
    Object.assign(fields, { ttfv_ms: elapsed(), ttfv_stage: stage, input_kind: entry.kind });
    fields = withToolContext("ttfv", stage, fields);
    const sent = !!visit && spend("ttfv", 100) && send("ttfv", stage, fields);
    record("ttfv", stage, fields, sent);
  } catch {}
}

// A tool guide opened in a new tab may have no access to this tab's audit mark.
function markAuditLinks() {
  function mark(event) {
    if (event.defaultPrevented) return;
    const link = closest(event.target, "a[href]:not([download])");
    if (!link || link.origin !== location.origin) return;
    const path = link.pathname;
    if (path !== "/" && path !== "/tools" && !reportableTool(path.slice(1), false) && !searchPageTool(path)) return;
    const params = new URLSearchParams(link.search);
    if (params.has("td_probe")) return;
    params.set("td_probe", "audit");
    if (qaRun) params.set("td_qa_run", qaRun);
    else params.delete("td_qa_run");
    link.search = params;
  }
  for (const type of ["click", "auxclick", "contextmenu"]) window.addEventListener(type, mark);
}

export function startMetrics(page, embedded = false) {
  // Never assigned in website builds, so the minifier drops what only a card does.
  if (typeof __SITE_BUILD__ === "undefined") panel = embedded;
  // How this website visit arrived, reduced to two fixed labels before
  // anything else runs. Then `via` leaves the address bar so a copied link
  // does not carry it on, whether or not reporting is on.
  // Chat card builds leave this out: nobody arrives at a card from a page or search.
  let entry;
  if (typeof __CARD_BUILD__ === "undefined" && !panel) {
    try {
      entry = entryFields({ referrer: globalThis.document?.referrer, search: globalThis.location?.search,
        self: globalThis.location?.hostname });
    } catch {}
    stripVia();
  }
  // Mark the first batch even where storage is blocked. A browser driven by
  // automation is a test or a robot, so on the production site it is marked too.
  const params = new URLSearchParams(globalThis.location?.search || "");
  const audit = params.get("td_probe"), run = params.get("td_qa_run");
  if (!panel) {
    probe = audit === "audit" ||
      (globalThis.location?.origin === "https://tooldrawer.app" && globalThis.navigator?.webdriver === true);
    qaRun = audit === "audit" && validQaRun(run) ? run : undefined;
  }
  // On the website, ?td_debug=1 marks this browser's events for filtering and
  // ?td_debug=0 clears it. It never turns reporting on. Panels never touch storage.
  if (!panel) try {
    const flag = params.get("td_debug");
    // A full store can still allow reads and reporting. Mark this page before trying to persist.
    if (flag === "1") {
      debug = true;
      localStorage.setItem("td-debug", "1");
    } else {
      if (flag === "0") localStorage.removeItem("td-debug");
      debug = localStorage.getItem("td-debug") === "1";
    }
  } catch {}
  // Tab attribution must survive a blocked browser store or a failed debug write.
  if (!panel) try {
    if (audit === "audit") {
      sessionStorage.setItem("td-probe", "audit");
      if (validQaRun(run)) sessionStorage.setItem("td-qa-run", run);
    } else if (audit === "0") {
      sessionStorage.removeItem("td-probe");
      sessionStorage.removeItem("td-qa-run");
    }
    // Storage may silently ignore a new run or a reset.
    if (!qaRun && audit !== "0") {
      probe ||= sessionStorage.getItem("td-probe") === "audit";
      const kept = sessionStorage.getItem("td-qa-run");
      if (probe && validQaRun(kept)) qaRun = kept;
    }
  } catch {}
  if (!panel) {
    if (typeof __CARD_BUILD__ === "undefined" && audit === "audit") markAuditLinks();
    // Detailed reports need opt-in. Otherwise basic diagnostics run unless
    // this browser turned them off or signals GPC or Do Not Track.
    webStarted = true;
    syncWeb({ initial: true });
    const sync = () => syncWeb();
    window.addEventListener("focus", sync);
    globalThis.document?.addEventListener?.("visibilitychange", sync);
    // These switches are on the website's own pages.
    if (typeof __CARD_BUILD__ === "undefined") for (const id of ["usage-choice", "basic-choice"])
      globalThis.document?.getElementById?.(id)?.addEventListener("change", sync);
    window.addEventListener("storage", (e) => {
      // A resumed tab may already be using the new generation or detailed epoch.
      // Only legacy visits without either need an explicit reset before sync.
      if (visit && (epoch === "basic" || !epoch) && e.key === BASIC_OFF_KEY && e.newValue === "off") enable(false);
      if (!e.key || e.key === key || e.key === key + "-epoch" || e.key === BASIC_OFF_KEY) sync();
    });
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) syncWeb({ restored: true });
    });
  }
  window.addEventListener("pagehide", e => {
    // A cached page can resume its retry budget when restored.
    flushLifecycle(() => {
      if (e.persisted) {
        // Suppress interruption recovery on another page while this one is cached.
        if (!panel) for (const [id, r] of live) r.resumeMarker = markers.suspend(id, r.run);
        return;
      }
      markRuns("run_closed");
      if (globalThis.document?.addEventListener && (panel || spend("exit", 1))) metric("lifecycle", "exit");
    }, !e.persisted);
  });
  window.addEventListener("pageshow", e => { if (e.persisted) reopenRuns(); });
  try {
    globalThis.document?.addEventListener?.("visibilitychange", () => {
      const doc = globalThis.document;
      if (!doc) return;
      const hidden = doc.visibilityState ? doc.visibilityState === "hidden" : doc.hidden === true;
      if (hidden) {
        flushLifecycle(() => {
          markRuns("run_hidden");
          metric("lifecycle", "hidden");
        });
      } else {
        metric("lifecycle", "visible");
      }
    });
  } catch {}
  for (const event of ["error", "unhandledrejection"])
    window.addEventListener(event, e => {
      if (event === "error" && mutedScriptError(e)) return;
      const stage = event === "error" ? "script" : "promise";
      const value = uncaughtValue(event, e);
      // The browser's ResizeObserver loop notice is benign: one report per view
      // under its own code, never an issue and never one of the three.
      if (value?.code === "resize_loop") {
        if (!resizeLoop) reportError(stage, value);
        resizeLoop = true;
        return;
      }
      if (visit && errors++ < 3) metric("issue", stage, activeRuns.get(tool));
      if (errors <= 3) reportError(stage, value);
    });
  // Only a visit's first page view says how the visit arrived.
  metric("page_viewed", page, {
    ...(typeof __CARD_BUILD__ === "undefined" && visit && !panel && freshVisit ? entry : {}),
    ...(typeof __CARD_BUILD__ === "undefined" && visit && !panel && !basic ? { return_band: returnBand(localStorage) } : {}),
  });
  freshVisit = false;
  recoverRuns();
  if (debug && !panel && globalThis.document?.body) diagnosticsDisclosure(document.body);
}

let resizeLoop = false;
// What an uncaught error or rejection threw. With no thrown value (a same-origin
// ErrorEvent without `error`, a rejection with no reason) the code comes from the
// browser's wording when it matches a rule, else a fixed no-value code. The
// name is ErrorEvent, so the browser's message never leaves the page.
export function uncaughtValue(event, e) {
  const value = event === "error" ? e?.error : e?.reason, message = String(e?.message ?? ""), code = classifyError(message);
  return value ?? { name: "ErrorEvent", message, code: /resizeobserver loop/i.test(message) ? "resize_loop"
    : code !== "unknown" ? code : event === "error" ? "script_no_value" : "promise_no_value" };
}

// A script error with no thrown value from outside the page's own origin. Browsers hand on
// errors from scripts of another origin this way (muted: no value, stack or file), and so do
// scripts a browser injects into every page, as Firefox on iPhone does. Our own scripts are
// inline or load with CORS, so their errors keep the thrown value, even `throw "text"`. A muted
// error says nothing we can act on, and it would count a working visit as a failure and use up
// the view's three error reports. No import.meta here: chat cards inline this in a classic script.
export function mutedScriptError(e, pageOrigin = globalThis.location?.origin) {
  if (e?.error != null) return false;
  try { return new URL(e.filename).origin !== pageOrigin; } catch { return true; }
}

// A collapsed, local-only log viewer. Loaded only when someone opens it.
function diagnosticsDisclosure(parent) {
  try {
    const details = document.createElement("details");
    details.className = "td-diagnostics-log";
    const summary = document.createElement("summary");
    summary.textContent = "Diagnostics log";
    const body = document.createElement("div");
    details.append(summary, body);
    let mounted;
    details.addEventListener("toggle", () => {
      if (!details.open || mounted) return;
      mounted = import("./diagnostics-view.js")
        .then(m => m.mountDiagnostics(body, { diagnosticLog, onDiagnostic, diagnosticSummary }))
        .catch(() => {
          mounted = undefined;
          body.textContent = "Couldn’t load the log. Check your connection, then close and open this again.";
        });
    });
    // Only a website page has a footer bar, so card builds leave its styling out.
    if (typeof __SITE_BUILD__ === "undefined") parent.append(details);
    else {
      // Sit under the page's footer bar and take its type: body itself has no font.
      const bar = parent.querySelector?.("footer.standalone-bar") ?? parent.querySelector?.("main");
      const look = bar && getComputedStyle(bar);
      if (bar) {
        details.style.cssText = "font-family:" + look.fontFamily + ";font-size:" +
          (bar.tagName === "FOOTER" ? look.fontSize : "12px") + ";color:" + look.color +
          ";padding:0 20px 24px;max-width:100%;overflow-wrap:anywhere";
        summary.style.cssText = "padding:13px 0;cursor:pointer";
      }
      if (bar?.tagName === "FOOTER") {
        bar.after(details);
        const left = bar.getBoundingClientRect().left + parseFloat(look.paddingLeft || "0") -
          details.getBoundingClientRect().left;
        if (Number.isFinite(left)) details.style.paddingLeft = Math.max(0, Math.round(left)) + "px";
      } else parent.append(details);
    }
  } catch {}
}

const panelDisclosure = " Share tool use, in more detail than card diagnostics: which buttons and controls you use, voice and model choices, file selection and edit counts, visibility changes, quality counts and feedback with ToolDrawer, PostHog and Sentry for this panel, and link the first run to the current chat request by a random ID. No files, text, error messages or chat content.";

// A cached card can still tell its host how a run ended before it gets a fresh ticket.
let awaitingTicket = false;
const outcomesOnly = () => awaitingTicket && !visit && !outcomesBlocked();

function syncPanelControls() {
  for (const input of globalThis.document?.querySelectorAll?.(".td-panel-metrics") ?? []) input.checked = reporting();
  if (diagnosticButton) {
    diagnosticHeading.textContent = "Card diagnostics: " + (outcomesOnly() ? "chat outcomes only" : visit ? "on" : "off");
    diagnosticButton.textContent = visit || outcomesOnly() ? "Turn off diagnostics" : "Turn on diagnostics";
    // The heading already shows it. This tells a screen reader.
    diagnosticStatus.className = "sr-only";
    diagnosticStatus.textContent = outcomesOnly() ? "Chat outcomes only" : visit ? "Diagnostics on" : "Diagnostics off";
  }
}

function setPanelReporting(on, limited = false) {
  // Basic starting on its own for this card keeps the result it just bound.
  // Turning reports back on, or opting in to detailed, starts unlinked.
  if (on && limited && privacySignal()) return;
  panelOff = !on;
  const keep = on && limited && !visit && !consented ? binding : undefined;
  basic = on && limited;
  consented ||= !on;
  enable(on);
  if (keep && visit) binding = keep;
  syncPanelControls();
  if (on && !visit && diagnosticStatus) {
    diagnosticStatus.className = "";
    diagnosticStatus.textContent = "Couldn’t start diagnostics in this card.";
  }
  metric("page_viewed", "panel");
  if (capabilities) metric("host", "connected", capabilities);
  // The tool opened before reporting started. Name it once for this view.
  if (on && openedAction) metric("tool_opened", openedAction);
}

function showDiagnostics(expired = false) {
  if (!panel || (!panelTicket && !expired) || diagnosticButton || document.getElementById("td-panel-diagnostics")) return;
  awaitingTicket = expired;
  const details = document.createElement("details");
  details.id = "td-panel-diagnostics";
  const summary = document.createElement("summary");
  diagnosticHeading = summary;
  details.append(summary);
  diagnosticButton = document.createElement("button");
  diagnosticButton.type = "button";
  diagnosticButton.onclick = () => {
    if (awaitingTicket && !visit && panelOff && !privacySignal()) {
      panelOff = false;
      syncPanelControls();
    } else setPanelReporting(!visit && !outcomesOnly(), true);
  };
  diagnosticStatus = document.createElement("div");
  diagnosticStatus.setAttribute("role","status");
  details.append(" On by default unless your browser sends Global Privacy Control or Do Not Track. This card sends the tool, run and save outcomes with timings, model loading steps, playback state, error types and codes, and device, browser and host app categories to ToolDrawer, PostHog and Sentry, grouped by random IDs for this card. Run reports also carry the random ID ToolDrawer’s server created for the request that opened this card. Never your text, files, filenames, error messages or which buttons you press. Detailed usage is a separate opt-in.", diagnosticButton, diagnosticStatus);
  syncPanelControls();
  const panels = document.getElementById("tool-panels");
  if (panels) panels.before(details);
  else document.body.prepend(details);
  // Decide once per card. Neither a second result nor a reconnect overrides Off.
  if (panelTicket && !visit && !consented && !privacySignal())
    setPanelReporting(true, true);
}

export function offerPanelMetrics(settings) {
  if (typeof __SITE_BUILD__ !== "undefined" || !panel) return;
  const label = document.createElement("label");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "td-panel-metrics";
  box.checked = reporting();
  box.onchange = () => setPanelReporting(box.checked);
  label.append(box, panelDisclosure);
  settings.append(label);
  diagnosticsDisclosure(settings);
  // What the chat learns when a run ends (run-outcome.js). Nothing reaches ToolDrawer.
  const told = document.createElement("p");
  told.textContent = OUTCOME_NOTICE;
  settings.append(told);
}

export function opened(id, action) {
  if (typeof id !== "string" || typeof action !== "string") return;
  if (id !== tool) {
    if (binding) unlinked = "other_tool";
    binding = undefined;
    // A held Voice result survives one trip home, to opt in, and the return.
    if (held && id === "home" && !held.visitedHome) held.visitedHome = true;
    else if (id !== "voice") held = undefined;
  }
  tool = id;
  openedAction = action;
  const route = {};
  if (visit && !panel && id === "voice" && action === "route") {
    try {
      const nav = performance.getEntriesByType("navigation")[0];
      if (nav?.responseStart > 0) route.ttfb_ms = Math.round(nav.responseStart);
      route.mount_ms = Math.min(86400000, Math.round(performance.now()));
    } catch {}
  }
  metric("tool_opened", action, route);
}

export function connected(name, caps) {
  if (typeof __SITE_BUILD__ !== "undefined") return;
  if (typeof name !== "string") name = "";
  clientName = name;
  if (device) device.host_app = currentHostApp();
  client = globalThis.location?.protocol === "sand-mcp-app:" ? "grok" : clientFamily(name);
  capabilities = { download: !!caps?.downloadFile, share: !!caps?.updateModelContext };
  // Report an existing visit before accepting a resource ticket. A new
  // diagnostics visit reports its own connection when it starts.
  metric("host", "connected", capabilities);
  // A host may omit tool-result metadata. A resource ticket stays in this
  // document and never creates a call binding.
  if (panel && !panelTicket)
    acceptPanelTicket(document.querySelector?.('meta[name="td-panel-ticket"]')?.content);
  showDiagnostics();
}

// A file rejected at selection never enters the runner. Let a chat panel
// and diagnostics see the same failed outcome without passing the file.
export function fileRejected(id, code) {
  const finish = begin(id, "file", {}, { keepResult: true });
  const error = { code };
  reportError("input_read", error, { tool: id });
  finish("failed", { stage: "read" }, error);
}

export function begin(id, action, data = {}, { keepResult = false } = {}) {
  syncWeb();
  // A drawer can keep showing an earlier result after an unsuccessful
  // replacement or step. Its next save belongs to that result.
  const previous = keepResult && { run: runs.get(id), workflow: workflows.get(id), input: armed.get(id) };
  // Any run spends a held result, so a run before opt-in never links later.
  const age = held && Date.now() - held.time;
  const late = !basic && held && !binding && id === "voice" && tool === id && age >= 0 && age < callLifetime && held.call;
  held = undefined;
  // The chat that opened the panel learns how the run ended (run-outcome.js),
  // with or without reporting. Fixed labels only.
  const began = performance.now();
  let run;
  let ended = false;
  const tell = (result, info, err) => {
    if (ended) return;
    ended = true;
    // Keep the unfinished clock for Retry, away from saves of the old file.
    if (previous?.input && result !== "step_complete" && result !== "ready") previous.input.paused = true;
    // The person's choice also stops the outcome: Card diagnostics turned off, or GPC or DNT.
    // Whether reporting is running (a ticket, metrics on) doesn't matter: nothing goes to ToolDrawer.
    if (outcomesBlocked()) return;
    runEnded(id, result, { run, ms: performance.now() - began, info, err });
  };
  // A run spends its result even without a ticket. Renewal cannot retroactively
  // report its finish or attribute another run to the same call.
  const unavailable = panel && (!consentCurrent() || !canSend());
  if (binding && (!visit || unavailable)) unlinkCall(binding.id === id ? "consumed" : "other_tool");
  if (!visit) return tell;
  if (unavailable) return tell;
  const active = visit;
  try {
    run = newId();
  } catch {
    return tell;
  }
  // Queue this visit's capability snapshot ahead of its first run start.
  if (firstRunHook && snapshotVisit !== visit) try { firstRunHook(); } catch {}
  const stop = watchPressure();
  observers.add(stop);
  const last = failed.get(id);
  const retry = data.retry && last && (typeof __SITE_BUILD__ !== "undefined" || ours(last.run)) ? last : undefined;
  failed.delete(id);
  const call_id = late || (binding?.id === id ? binding.call : undefined);
  // Why this card run has, or lacks, the call ID. Cards only.
  const call_link = typeof __SITE_BUILD__ !== "undefined" || !panel ? undefined : late ? "late_detailed" : call_id ? "linked" : binding ? "other_tool" : unlinked;
  bindCall();
  if (panel) unlinked = call_id ? "consumed" : call_link;
  if (typeof __SITE_BUILD__ === "undefined") claim(run);
  runs.set(id, run);
  if (call_id) {
    if (runCalls.size >= 64) runCalls.delete(runCalls.keys().next().value);
    runCalls.set(run, call_id);
  }
  if (retry) workflows.set(id, retry.workflow);
  else if (action !== "step" || !workflows.has(id) || (typeof __SITE_BUILD__ === "undefined" && !ours(workflows.get(id)))) workflows.set(id, run);
  data = { ...data, retry_of: retry?.run, call_id, call_link: undefined, workflow: workflows.get(id) };
  activeRuns.set(id, {run, workflow:data.workflow});
  const start = performance.now();
  live.set(id, { run, start, stage: "work" });
  markers.start({ tool: id, run, visit, backend: toolContext.get(id)?.backend });
  // Queue just before run_started so the start flushes both unless the batch fills.
  if (late) metric("host", "linked", { tool: id, call_id, run });
  metric("run_started", action, { ...data, call_link, tool: id, run });
  let done = false;
  return (result, info = {}, err) => {
    if (done) return;
    syncWeb();
    if (active !== visit) return tell(result, info, err);
    done = true;
    if (activeRuns.get(id)?.run === run) activeRuns.delete(id);
    // A run with no model load of its own and no backend known for its tool
    // computed nothing (a sample opened, a cached take): it says `none`. A run
    // that loaded a model keeps whatever backend was named, or none at all.
    const note = live.get(id)?.run === run ? live.get(id) : undefined;
    const idle = !note?.model_id && (data.backend ?? info.backend ?? toolContext.get(id)?.backend) === undefined;
    if (note) live.delete(id);
    markers.finish(id, run);
    observers.delete(stop);
    if (runs.get(id) === run) {
      const failure = ["failed", "timeout", "blocked"].includes(result);
      if (failure) failed.set(id, { run, workflow: data.workflow });
      if (previous && (failure || result === "cancelled")) {
        if (previous.run) runs.set(id, previous.run);
        else runs.delete(id);
        if (previous.workflow) workflows.set(id, previous.workflow);
        else workflows.delete(id);
      }
    }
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
        VoiceLoadError: "network",
        EncodingError: "encoding",
        NotAllowedError: "permission",
      }[err.name] ||
        "unknown");
    // A failed run names its cause with the code its td_error carried, so the
    // two join without a query by run ID: the error that ended it, with the
    // code it was reported with (code that reported a stand-in marks the
    // original too), else the run's last reported error.
    let err_code;
    try {
      const [last, code] = runErrors.get(run) ?? [];
      if (!["ready", "step_complete", "cancelled"].includes(result))
        err_code = !err || (code && (last === err || wasReported(err))) ? code : classifyError(err);
    } catch {}
    runErrors.delete(run);
    // A decoder can report a specific reason and throw a generic error.
    // Give the host the same fixed code as the completed run.
    tell(result, info, err_code ? { code: err_code } : err);
    metric("run_finished", result, {
      ...data,
      ...info,
      ...stop(),
      tool: id,
      run,
      problem,
      ...(idle && { backend: "none" }),
      ...(err_code && { err_code }),
      ms: Math.min(86400000, Math.max(0, Math.round(performance.now() - start))),
    });
  };
}

// Playback of a tool's own media player, pinned to that tool and its latest
// run. Basic and detailed. At most 150 per tool in a view.
export function mediaPlayback(id = tool) {
  return (action, data) => {
    try {
      if (visit && spend("playback:" + id, 150)) metric("playback", action, { tool: id, run: runs.get(id), workflow: workflows.get(id), ...data });
    } catch {}
  };
}

export function outcome(event, id = tool) {
  const run = runs.get(id),
    workflow = workflows.get(id),
    active = visit,
    view = viewId,
    result = event === "export" && latestOutcome();
  let format;
  const current = () => active === visit && view === viewId;
  const report = (action, data) => {
    if (!current()) return;
    // A finished save marks only the result that was current at request time.
    if (event === "export") {
      if (typeof data?.format === "string") format = data.format;
      if ((action === "browser_started" || action === "host_confirmed") && !outcomesBlocked()) resultSaved(id, format, result, run);
    }
    metric(event, action, { tool: id, run, workflow, ...data });
  };
  if (event === "action_taken") report.error = err => {
    if (current() && runs.get(id) === run) reportError("output", err, { tool: id, run });
  };
  if (event === "export") report.error = (err, data) => {
    if (current()) reportError("export", err, { ...data, tool: id, run });
  };
  return report;
}
