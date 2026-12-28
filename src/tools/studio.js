import { allowDownload, downloadMB } from "./model-storage.js";
import { desktopChrome, shortRecordings, slowConnection } from "./device.js";
import { MAX_REMOVE_MUSIC_MINUTES, MAX_REMOVE_MUSIC_PHONE_MINUTES } from "./limits.js";
import { processingMeter, showTransfer } from "../ui/components/model-progress.js";
import { begin, control, fileRejected, firstValue, inputGiven, metric, outcome, reportError, reporting, runReached } from "../ui/metrics.js";
import { canCompile, loadsEarly, recordBlock } from "./capabilities.js";
import { hold, release } from "./warm.js";
import { VIDEO_FOLDER, canEditVideo } from "./edit-video/support.js";
import { REFRAME_FOLDER, canReframeVideo } from "./reframe-video/support.js";
import { el, button, line, editGuard, resetPicker, focusIfLost } from "./controls.js";
import { actionKey } from "../ui/components/controls.js";
import { drawerDiagnostic } from "../telemetry/vocab.js";
import { wasReported } from "../telemetry/reported.js";
import { exampleLanding } from "../search-paths.js";

// Plain words for the entry screen. Model names belong in How it works.
export function downloadHint({ size }) {
  return /\d/.test(size) ? "First use downloads about " + size : size;
}

// What the person hands over, in their own words.
export function inputNoun(tool) {
  const accept = String(tool.accept || "");
  if (accept.includes("audio")) return "recording";
  if (accept.startsWith("video/*")) return "video";
  if (/^image\//.test(accept) && !/pdf|text|csv|video/.test(accept)) return "photo";
  if (/pdf|text|\.md/.test(accept)) return "document";
  return "file";
}
export function privacyLine(tool) {
  const noun = inputNoun(tool);
  return "Your " + noun + (/s$/.test(noun) ? " stay" : " stays") + " on this device";
}

// The video tools keep a finished video in private storage. A page that closed or
// crashed can leave one behind. Look before loading the editor, which clears it.
const editedVideos = [VIDEO_FOLDER, async () => (await import("./edit-video.js")).clearLeftovers()];
async function clearLeftovers([name, clear]) {
  try {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
    for await (const _ of folder.keys()) return await clear();
  } catch { /* No storage here, or nothing in it. */ }
}

// What each tool in drawers.js needs from this drawer.
// open: load the tool's code and start on the files. scripts/build-html.mjs
//   looks for the first three by their exact text.
// warm: the worker its jobs use. While the tool is open, it loads the runtime
//   and, from weights this device already cached, the model itself.
// promised: the sample that homepage demo links (#example) and task pages name.
// A video tool also has supported (can this browser read and write video, asked
//   before a video is chosen), its verb, and leftovers (the folder and how to clear it).
export const needs = {
  upscale: {
    open: async (ctx, [file]) => { return (await import("./photos.js")).upscale(ctx, file); },
    warm: "upscale",
    promised: "Upscale the butterfly sample",
  },
  cutout: {
    open: async (ctx, [file]) => { return (await import("./local-vision.js")).cutout(ctx, file); },
    warm: "cutout",
    promised: "Cut out the daisy sample",
  },
  "clean-audio": {
    open: async (ctx, [file]) => { return (await import("./sound.js")).soundTool(ctx, file); },
    promised: "Clean the noisy clip sample",
  },
  "edit-video": {
    open: async (ctx, files) => (await import("./edit-video.js")).run(ctx, files),
    supported: canEditVideo, verb: "edit", leftovers: editedVideos,
  },
  "add-captions": {
    open: async (ctx, files) => (await import("./edit-video/captions.js")).runCaptions(ctx, files),
    supported: canEditVideo, verb: "edit", leftovers: editedVideos,
  },
  "reframe-video": {
    open: async (ctx, files) => (await import("./reframe-video.js")).runReframe(ctx, files),
    supported: canReframeVideo, verb: "reframe",
    leftovers: [REFRAME_FOLDER, async () => (await import("./reframe-video.js")).clearReframeLeftovers()],
  },
  "find-moments": {
    open: async (ctx, files) => (await import("./find-moments.js")).runFindMoments(ctx, files),
    supported: () => ({ ok: true }), verb: "search", leftovers: ["find-moments", async () => {}],
  },
  "identify-speakers": {
    open: async (ctx, files) => (await import("./identify-speakers.js")).runIdentifySpeakers(ctx, files),
  },
  "remove-music": {
    open: async (ctx, files) => (await import("./remove-music.js")).runRemoveMusic(ctx, files),
  },
};

export function registerNeed(id, entry) {
  needs[id] = entry;
}

// The code that tells a half-copied file from a whole one. Tools ask for it when
// they open and when someone looks for a file, before the connection can go.
const checks = {
  photo: () => import("./image-copy.js"),
  recording: () => import("./audio-copy.js"),
};
const CHECK = { cutout: "photo", upscale: "photo", "clean-audio": "recording", "identify-speakers": "recording", "remove-music": "recording" };
const warmCheck = id => checks[CHECK[id]]?.().catch(() => {});

export function mountDrawer(tool, options) {
  const { container, onStatus } = options;
  let preparation;
  let pick = el("input"), pickerTimer, warmTimer;
  const { open, warm: key, promised, supported: videoTool, verb, leftovers } = needs[tool.id];
  // This chat can never run the tool. Say so before anyone looks for a file.
  const blocked = typeof __SITE_BUILD__ === "undefined" && !canCompile() && !options.isStandalone();
  const BLOCKED = "This chat blocks on-device processing. Open ";
  // Clean Audio uses the Speech to Text intake: one line and a shared key.
  const clean = tool.id === "clean-audio";
  // Telemetry: fixed control labels and counts only, never text. Never throws.
  const ctl = (id, data) => {
    try {
      control(id, { tool: tool.id, ...data });
    } catch {}
  };
  function choose() {
    if (!canOpen()) return;
    // Some chat hosts silently ignore the native chooser.
    try {
      pick.click();
      warmCheck(tool.id);
      // Load the model while the person finds their file, if opening did not.
      if (typeof __SITE_BUILD__ !== "undefined" && loadsEarly()) options.loadModel?.();
      if (clean) metric("audio_control", "pick_file", {tool: tool.id});
      if (!options.isStandalone()) {
        clearTimeout(pickerTimer);
        pickerTimer = setTimeout(() => {
          if (!job && !container.hidden && !face.hidden && !notice.textContent) unavailable();
        }, 1000);
      }
    } catch (err) {
      reportError("ui", drawerDiagnostic(err), { tool: tool.id });
      unavailable();
    }
  }
  // Load this tool's model before there is a file, for the website's model
  // line (model-note.js). A job joins this load, and closing the tool stops it.
  // savedOnly: read the copy on this device and download nothing. Resolves true,
  // false when the model did not start, or undefined when it was not tried.
  const preloadModel = typeof __SITE_BUILD__ === "undefined" ? undefined : async (report, signal, savedOnly) => {
    if (job || preparation || (!clean && !key) || !canCompile()) return;
    const controller = new AbortController();
    const pending = preparation = { controller, report };
    // A job that joined still needs this load. It has a Cancel of its own.
    const cancel = () => job || controller.abort();
    signal.addEventListener("abort", cancel, { once: true });
    const ctx = {
      tool, signal: controller.signal, preloadOnly: true, savedOnly,
      status(_message, _fraction, transfer) {
        if (transfer && !controller.signal.aborted) pending.report(pending.latest = transfer);
      },
    };
    pending.task = (async () => {
      if (clean) {
        const audio = await import("./sound.js");
        ctx.signal.throwIfAborted();
        await audio.prepareNoise(ctx);
      } else {
        const { preload } = await import("./inference.js");
        ctx.signal.throwIfAborted();
        hold(key);
        await preload(ctx, key);
      }
      return !controller.signal.aborted || undefined;
    })().catch(() => controller.signal.aborted ? undefined : false);
    try { return await pending.task; }
    finally {
      signal.removeEventListener("abort", cancel);
      if (preparation === pending) preparation = null;
    }
  };
  const studio = el("div", "studio"),
    hero = clean ? actionKey(tool.pick, { primary: true }) : button("", choose),
    face = el("div", clean ? "intake clean-intake" : "intake"),
    body = el("div", "output"),
    notice = el("div", "note"),
    progress = el("progress"),
    cancel = button("Cancel", () => {
      ctl("studio.cancel");
      const step = job && job !== replacingJob && face.hidden;
      stop();
      if (step) interrupt();
      // Cancel hides itself. Keep keyboard focus on the next step.
      (retry.hidden ? (face.hidden ? resultFocus() || clear : hero) : retry).focus({preventScroll:true});
    }),
    retry = button("Retry", null),
    clear = button("Start over", clean ? () => {
      if (clear.disabled) return;
      outcome("audio_control", tool.id)("start_over");
      reset();
      hero.focus();
    } : () => {
      if (clear.disabled) return;
      ctl("studio.start_over");
      ifDiscarded("Start over", () => {
        reset();
        hero.focus();
      });
    });
  pick.type = "file";
  pick.accept = tool.accept;
  pick.multiple = !!tool.multiple;
  pick.hidden = true;
  // Retry's onclick changes with each failure; count the press here. Clean
  // Audio already records its file choice as audio_control pick_file, and a
  // Retry after a decoding error opens the picker directly.
  retry.addEventListener("click", () => ctl("studio.retry"));
  if (!clean) hero.addEventListener("click", (event) => event.isTrusted && ctl("studio.pick"));
  // Tests and the command palette find every drawer's file control by .pick.
  hero.className = "pick";
  hero.setAttribute("aria-describedby", tool.id + "-formats");
  let lead;
  if (clean) {
    hero.onclick = choose;
    lead = el("p", "clean-line", "Reduce background noise in an audio or video recording. " + privacyLine(tool) + ".");
    lead.id = tool.id + "-formats";
  } else {
    const label = el("span");
    // The page text is written for a computer. A phone's limit is lower.
    label.append(el("small", "", tool.id === "remove-music" && shortRecordings()
      ? tool.formats.replace(MAX_REMOVE_MUSIC_MINUTES + " min", MAX_REMOVE_MUSIC_PHONE_MINUTES + " min") : tool.formats));
    // Only the tools that save a video need it, and only elsewhere.
    if (videoTool && verb !== "search" && !desktopChrome()) label.append(el("small", "", "Works best in Chrome on a computer."));
    // The website's shared model line covers the tools it lists. For any other
    // tool, say the size here, before someone commits to the download.
    const modelSize = !blocked && (typeof __SITE_BUILD__ === "undefined" || !(tool.id in downloadMB)) && downloadHint(tool);
    if (modelSize) label.append(el("small", "", modelSize));
    const key = el("strong");
    key.append(el("span", "cap", tool.pick));
    hero.append(key, label);
    hero.setAttribute("aria-label", tool.pick);
    label.id = tool.id + "-formats";
  }
  const info = el("div", "readout");
  info.setAttribute("role", "status");
  progress.setAttribute("aria-label", tool.name);
  info.append(notice, progress);
  const activity = el("div", "activity");
  activity.append(info, cancel, retry);
  const fileName = el("span", "filename");
  const head = line(fileName, clear);
  if (clean) {
    const keys = el("div", "transport td-keys");
    keys.append(hero);
    face.append(lead, keys);
  } else face.append(hero);
  studio.append(pick, face, head, body, activity);
  container.append(studio);
  let activation = 0;
  const interruptions = new Set();
  // Abandon actions on the current result without disposing it. The person
  // can come back to it, including after a failed or cancelled replacement.
  function interrupt() {
    activation++;
    for (const stop of interruptions) stop();
  }
  // unsaved: set by a result that holds edits, through ctx.guard.
  let job, replacingJob = null, resultController = null, unsaved, tidied = false, resultEpoch = 0,
    urls = [],
    disposers = [],
    brief;
  const view = () => {
    const busy = !!job;
    options.onModelUse?.(busy);
    if (!busy) brief = clearTimeout(brief);
    retry.hidden = busy || !retry.onclick;
    clear.disabled = busy;
    // A file that cannot be read has only one way on: another file.
    const another = retry.onclick === choose;
    retry.textContent = another ? "Choose another" : "Retry";
    head.hidden = !face.hidden && (retry.hidden || another);
    progress.hidden = cancel.hidden = !busy;
    face.inert = busy;
    body.inert = busy;
    // With an earlier result on screen, the progress goes under the new file's name and that result steps back.
    studio.classList.toggle("replacing", busy && job === replacingJob);
    if (clean) {
      hero.disabled = busy;
      face.setAttribute("aria-busy", busy);
    }
    info.hidden = !busy && !notice.textContent;
    activity.hidden = !!brief || (info.hidden && retry.hidden);
    // Plain text: the shell builds the status line with textContent.
    onStatus(busy ? "Working on this device" : privacyLine(tool));
  };
  function warn(...message) {
    notice.replaceChildren(...message);
    view();
  }
  function unavailable(message = "No file picker? Open ") {
    warn(message, options.browserLink(), " in your browser.");
  }
  function canOpen() {
    // Checked before the picker opens, so nobody chooses a video for nothing.
    if (videoTool?.() === false) {
      recordBlock(tool.id, "runtime-blocked");
      if (options.isStandalone()) warn(`This browser can't ${verb} video. Use Chrome on a computer.`);
      else unavailable(`This chat can't ${verb} video. Open `);
      return false;
    }
    if (options.isStandalone() || canCompile()) return true;
    recordBlock(tool.id, "wasm-blocked");
    unavailable(BLOCKED);
    return false;
  }
  function stop() {
    const quiet = job?.ownStop;
    job?.abort();
    job = null;
    if (quiet) warn();
    else warn(retry.onclick ? "Stopped. You can try again." : "Stopped.");
  }
  const ask = editGuard(tool.id);
  function ifDiscarded(action, go) {
    if (!unsaved?.()) return go();
    const epoch = resultEpoch;
    ask(action + " and lose your edits? Save first to keep them.", () => {
      if (resultEpoch !== epoch) return;
      go();
    });
  }
  const resultFocus = () => body.querySelector(clean ? ".round" : "[data-focus-result]");
  function disposeResult() {
    resultEpoch++;
    unsaved = null;
    const prevController = resultController;
    resultController = null;
    prevController?.abort();
    for (const d of globalThis.document?.body?.querySelectorAll?.("dialog") ?? [])
      if (d.open && d.getAttribute?.("aria-describedby") === tool.id + "-unsaved") d.close?.();
    for (const f of disposers.splice(0)) f();
    for (const url of urls.splice(0)) URL.revokeObjectURL(url);
    body.querySelectorAll("video,audio").forEach((m) => {
      m.pause?.();
      m.removeAttribute("src");
      m.load?.();
    });
  }
  function reset() {
    container.querySelector(".td-feedback")?.remove();
    job?.abort();
    job = replacingJob = retry.onclick = null;
    disposeResult();
    face.hidden = false;
    body.replaceChildren();
    fileName.textContent = "";
    notice.textContent = "";
    view();
  }
  async function run(work, source = "step", inputs, { replacing = false, previousFileName = "" } = {}) {
    if (job) return;
    container.querySelector(".td-feedback")?.remove();
    const opening = source !== "step";
    const pressed = document.activeElement;
    if (!opening) retry.onclick = null;
    const finish = begin(tool.id, source, inputs, { keepResult: replacing || !opening }),
      quality = outcome("quality", tool.id);
    const local = (job = new AbortController()),
      signal = local.signal;
    if (replacing) replacingJob = local;
    // Stage each run's resources locally until it commits (or succeeds for a step),
    // keeping any completed result and its resources intact across failed replacements.
    let committed = false,
      ownerEpoch = resultEpoch,
      stagedUnsaved;
    const stagedUrls = [], stagedDisposers = [];
    const stale = () => signal.aborted || (committed && ownerEpoch !== resultEpoch);
    const disposeStaged = () => {
      for (const f of stagedDisposers.splice(0)) f();
      for (const url of stagedUrls.splice(0)) URL.revokeObjectURL(url);
      stagedUnsaved = undefined;
    };
    const commitResult = () => {
      if (committed) return;
      committed = true;
      disposeResult();
      ownerEpoch = resultEpoch;
      resultController = local;
      if (replacingJob === local) replacingJob = null;
      urls.push(...stagedUrls.splice(0));
      disposers.push(...stagedDisposers.splice(0));
      unsaved = stagedUnsaved ?? null;
      stagedUnsaved = undefined;
    };
    // For an export made inside a step, finish processing before asking
    // whether to save it. The host may confirm or decline later.
    let exporting = false;
    const stepComplete = () => finish("step_complete", { warm: ctx.warm });
    const meter = typeof __SITE_BUILD__ !== "undefined" ? processingMeter(notice, tool.id) : null;
    let presentResult;
    signal.onabort = () => {
      brief = clearTimeout(brief);
      meter?.reset();
      finish("cancelled");
      if (replacingJob === local) replacingJob = null;
      if (!committed) {
        disposeStaged();
        if (replacing) fileName.textContent = previousFileName;
        return;
      }
      if (opening) unsaved = null;
    };
    const ctx = {
      ...options,
      get activation() { return activation; },
      tool,
      body,
      signal,
      isSample: source === "sample",
      run: (next, nextSource, nextInputs) => {
        if (!stale()) return run(next, nextSource, nextInputs);
      },
      exportReady() { exporting = true; stepComplete(); },
      /** The tool says in its own words that this job was cancelled. */
      ownStop() { local.ownStop = true; },
      measure(check, items, issues = 0) {
        const n = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 1e6;
        if (!signal.aborted && typeof check === "string" && n(items) && n(issues))
          quality("checked", { check, items, issues });
      },
      // `check` says whether the result holds edits that Start over or
      // another file would lose.
      guard(check) {
        if (stale() || !opening) return;
        if (committed) unsaved = check;
        else stagedUnsaved = check;
      },
      cleanup(f) {
        if (stale()) f();
        else if (committed) disposers.push(f);
        else stagedDisposers.push(f);
      },
      onInterrupt(f) {
        interruptions.add(f);
        ctx.cleanup(() => interruptions.delete(f));
      },
      url(blob) {
        signal.throwIfAborted();
        if (committed && ownerEpoch !== resultEpoch)
          throw Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
        const url = URL.createObjectURL(blob);
        (committed ? urls : stagedUrls).push(url);
        return url;
      },
      status(message, fraction, transfer, singlePassUnits) {
        signal.throwIfAborted();
        if (job !== local) return;
        if (meter) {
          if (!transfer) return meter.update(message, fraction, singlePassUnits);
          meter.reset();
          return showTransfer(notice, transfer);
        }
        notice.textContent = message;
        if (fraction == null) progress.removeAttribute("value");
        else progress.value = fraction;
      },
      show(...nodes) {
        signal.throwIfAborted();
        const present = () => {
          if (opening) commitResult();
          face.hidden = true;
          body.replaceChildren(...nodes);
          valueShown(ctx);
        };
        // Keep the intake (or previous result during replacement) in place until ready.
        if (meter || opening) presentResult = present;
        else present();
      },
    };
    if (!reporting()) ctx.measure = undefined;
    ctx.status("Opening locally…");
    // On the website a GPU can finish a photo in a tenth of a second. Progress
    // that comes and goes that fast only flashes and moves the page twice, so
    // give a job a moment first. A message or a download already on screen stays.
    brief = clearTimeout(brief);
    if (meter && activity.hidden && !preparation) brief = setTimeout(() => {
      brief = 0;
      view();
    }, 300);
    view();
    try {
      await work(ctx);
      signal.throwIfAborted();
      if (!presentResult && replacing) {
        brief = clearTimeout(brief);
        meter?.reset();
        retry.onclick = null;
        notice.textContent = "";
        finish("cancelled");
        local.abort();
        return;
      }
      if (meter) {
        await meter.finish();
        signal.throwIfAborted();
      }
      if (presentResult) presentResult();
      else if (opening) {
        commitResult();
        valueShown(ctx);
      } else {
        committed = true;
        ownerEpoch = resultEpoch;
        urls.push(...stagedUrls.splice(0));
        disposers.push(...stagedDisposers.splice(0));
      }
      signal.onabort = null;
      retry.onclick = null;
      notice.textContent = "";
      stepComplete();
      options.onResult?.();
      options.onCacheChanged?.();
    } catch (e) {
      if (!signal.aborted) {
        // A quick failure can beat the delayed preload. Let Retry start the
        // next load instead of failing again behind the error message.
        clearTimeout(warmTimer);
        const timedOut = e?.name === "TimeoutError" || e?.name === "VoiceFrameTimeout";
        // A refused download can also throw SecurityError after processing succeeded.
        const blocked = !exporting && await import("./inference.js").then((m) => m.executionBlocked(e), (err) => {
          reportError("network", drawerDiagnostic(err), { tool: tool.id, err_site: "studio_runner" });
          return false;
        });
        const advise = blocked ? null : await import("./studio-recovery.js").then(m => m.drawerRecovery, () => () =>
          ({ message: "Could not load this tool. Check your connection, then choose Retry.", stage: "network" }));
        if (signal.aborted || job !== local) return;
        const beforeResult = opening && !committed;
        const recovery = advise?.(e, {
          id: tool.id, noun: inputNoun(tool), source, replacing, videoTool: !!videoTool,
          fileName: source === "file" && inputs?.files === 1 ? fileName.textContent : "",
        });
        try {
          // The tool may have reported it already, at a more specific stage.
          if (!wasReported(e)) reportError(recovery?.stage || "run", drawerDiagnostic(e), { tool: tool.id });
        } catch {}
        // A model may warm in parallel. A file that failed to open stopped
        // at read or decode, regardless of how far that load progressed.
        const reached = runReached(tool.id);
        const stage = recovery?.stage === "input_decode" ? "decode" : recovery?.stage === "input_read" ? "read"
          : reached && reached !== "work" ? reached : beforeResult ? "load" : "work";
        finish(blocked ? "blocked" : timedOut ? "timeout" : "failed",
          { stage, warm: ctx.warm }, e);
        local.abort();
        if (!exporting) recordBlock(tool.id, blocked ? "runtime-blocked" : "processing");
        if (blocked) unavailable("Local processing blocked. Open ");
        else {
          if (recovery.action === "replace") retry.onclick = null;
          if (recovery.action === "pick") retry.onclick = choose;
          if (recovery.action === "refresh_sample") retry.onclick = () => openFiles([], { sample: true, again: true, refreshSample: true });
          const message = (replacing ? "Your previous result is still here. " : "") + recovery.message;
          if (recovery.browser && !options.isStandalone()) unavailable(message + " Or open ");
          else notice.textContent = message;
        }
      }
    } finally {
      // A job context can outlive its result. Drop the closure over the preview nodes.
      presentResult = undefined;
      if (replacingJob === local) replacingJob = null;
      if (job === local) {
        job = null;
        view();
        // A step can leave its button in place, for example when a save fails.
        if (!container.hidden) {
          if (!retry.hidden) focusIfLost(retry, source === "sample" && sample);
          // A rejected first file has no Retry. The next step is choosing another.
          else if (!face.hidden) focusIfLost(hero);
          // A result can be taller than the window. Stay where the person is.
          else focusIfLost(!opening && pressed && body.contains(pressed) ? pressed : resultFocus(), null, { preventScroll: true });
        }
      }
    }
  }
  // Time to first value: a drawer's first rendered result. Never throws.
  const valueShown = (ctx) => firstValue(tool.id, "first_result", typeof ctx.warm === "boolean" ? { warm: ctx.warm } : {});
  // via: how the files arrived when the caller knows (drop, paste, other).
  const openFiles = (files, { sample, again, via, confirmed, refreshSample } = {}) => {
    if (!canOpen()) return;
    if (typeof __SITE_BUILD__ !== "undefined" && tool.id in downloadMB && !allowDownload(tool.id)) return;
    if (!sample && !files?.length) return job || face.hidden ? undefined : unavailable();
    if (files.length > 1 && !pick.multiple) {
      if (!job) retry.onclick = null;
      return warn("Choose one file at a time.");
    }
    if ([...files].some((f) => !f?.size)) {
      if (!job) {
        retry.onclick = null;
        fileRejected(tool.id, "empty_input");
      }
      return warn("Empty file. Choose another copy.");
    }
    if (clean && face.hidden && !job && !confirmed && !again) {
      // Ask, then use the staged replacement path. Keep the current recording
      // available if the person declines or cleanup fails.
      const epoch = resultEpoch, opened = activation;
      return ask("Replace this recording? Save the current WAV first to keep it.", () => {
        if (resultEpoch === epoch && activation === opened && !job)
          openFiles(files, { via, confirmed: true });
      }, "Replace recording", "Keep this one");
    }
    // A round trip between photo tools can land on a PNG the person still needs.
    // Let them keep it, and stage a confirmed replacement until it succeeds.
    if (typeof __FLUX_DEV__ !== "undefined" && __FLUX_DEV__ && via === "other" &&
        (tool.id === "cutout" || tool.id === "upscale") && face.hidden && !confirmed && !again) {
      const epoch = resultEpoch, opened = activation;
      return ask("Replace this result? Save the PNG first if you want to keep it.", () => {
        if (epoch === resultEpoch && opened === activation) openFiles(files, { via, confirmed: true });
      }, "Replace result", "Keep this one");
    }
    const supersedingReplacement = !!job && job === replacingJob;
    if (!confirmed && !supersedingReplacement && unsaved?.()) return ifDiscarded("Open another " + inputNoun(tool), () => {
      openFiles(files, { sample, again, via, refreshSample, confirmed: true });
    });
    if (job) {
      const active = job;
      job = null;
      active.abort();
    }
    const replacing = face.hidden;
    const previousFileName = replacing ? fileName.textContent : "";
    if (!replacing) {
      disposeResult();
      notice.textContent = "";
    } else {
      interrupt();
      body.querySelectorAll("video,audio").forEach((m) => m.pause?.());
    }
    retry.onclick = null;
    retry.onclick = () => {
      openFiles(files, { sample, again: true, via });
    };
    inputGiven(tool.id, sample ? "sample" : via || "file", { keep: again });
    fileName.textContent = sample ? "Sample" : files.length > 1 ? files.length + " files" : files[0].name;
    run(async (ctx) => {
      if (sample) {
        ctx.status("Opening sample…");
        // A successful response with broken audio can be cached for a year.
        // Bypass it only after an example failure. A model retry can reuse it.
        ctx.sampleCache = refreshSample ? "reload" : "default";
        files = await import("./examples.js").then(m => m.examples(tool.id, ctx))
          .catch(e => { throw Object.assign(e, { sample: true }); });
        ctx.signal.throwIfAborted();
        fileName.textContent = files[0].name;
      }
      // A file chosen mid-download takes over the same worker and progress.
      const pending = typeof __SITE_BUILD__ !== "undefined" && preparation;
      if (pending) {
        ctx.warm = false;
        const stop = () => pending.controller.abort();
        ctx.signal.addEventListener("abort", stop, { once: true });
        pending.report = transfer => {
          if (!ctx.signal.aborted) ctx.status("Loading model…", undefined, transfer);
        };
        if (pending.latest) pending.report(pending.latest);
        else ctx.status("Preparing model…");
        try { await pending.task; }
        finally { ctx.signal.removeEventListener("abort", stop); }
        ctx.signal.throwIfAborted();
      }
      return open(ctx, files);
    }, sample ? "sample" : "file", {
      retry: again || undefined,
      files: sample ? undefined : Math.min(files.length, 1000),
      mb: sample ? undefined : Math.min(10000, Math.ceil(files.reduce((n, f) => n + f.size, 0) / 1e6)),
    }, { replacing, previousFileName });
  };
  const acceptFiles = (files, { sample, again, via } = {}) => openFiles(files, { sample, again, via });
  const sample = button("Try a sample", () => {
    ctl("studio.sample");
    acceptFiles([], { sample: true });
  });
  const syncSample = () => {
    sample.textContent = promised && exampleLanding() ? promised : "Try a sample";
  };
  sample.className = "example";
  face.append(sample);
  pick.oncancel = () => {
    metric("action_taken", "picker_cancel", {tool:tool.id});
    clearTimeout(pickerTimer);
    if (notice.querySelector("a")) warn();
  };
  pick.onchange = () => {
    clearTimeout(pickerTimer);
    if (!container.hidden && pick.files?.length) acceptFiles([...pick.files]);
    pick.value = "";
  };
  const hasFiles = (e) =>
    Array.from(e.dataTransfer?.types || []).includes("Files") || !!e.dataTransfer?.files?.length;
  studio.addEventListener("dragover", (e) => {
    if (!hasFiles(e) || container.hidden || document.querySelector?.("dialog[open]")) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    hero.classList?.add("drag");
  });
  studio.addEventListener("dragleave", (e) => {
    if (e.relatedTarget && studio.contains?.(e.relatedTarget)) return;
    hero.classList?.remove("drag");
  });
  studio.addEventListener("drop", (e) => {
    if (!hasFiles(e) || container.hidden || document.querySelector?.("dialog[open]")) return;
    // preventDefault marks the drop as handled so page-wide and host drop listeners skip it.
    e.preventDefault();
    hero.classList?.remove("drag");
    const files = e.dataTransfer?.files;
    if (files?.length) acceptFiles([...files], { via: "drop" });
  });
  view();
  return {
    get modelBusy() { return !!job; },
    get changes() { return resultEpoch + activation; },
    preloadModel,
    async releaseModel() {
      clearTimeout(warmTimer);
      interrupt();
      if (key) {
        release(key);
        hold(key);
      }
      if (clean) await (await import("./sound.js")).releaseNoise();
    },
    acceptFiles,
    onHashChange: syncSample,
    onActivate() {
      syncSample();
      view();
      if (!blocked) warmCheck(tool.id);
      if (blocked && !notice.textContent) unavailable(BLOCKED);
      if (leftovers && !tidied) {
        tidied = true;
        // A download begun just before a reload may still be reading its file.
        setTimeout(clearLeftovers, 60000, leftovers);
      }
      clearTimeout(warmTimer);
      if (typeof __SITE_BUILD__ !== "undefined") {
        if (key) hold(key);
        return;
      }
      // Let the panel paint first. Skip on data saver and slow connections.
      const opened = activation;
      if (key) warmTimer = setTimeout(() => {
        if (opened !== activation || document.hidden || slowConnection() || !canCompile()) return;
        // A job is already loading the model. Keep its worker, not a second one.
        if (job) return hold(key);
        const failed = (err) => reportError("network", drawerDiagnostic(err), { tool: tool.id, err_site: "studio_warm" });
        import("./inference.js").then((m) => opened === activation && m.prepareModel(key, tool.id), failed);
      }, 250);
    },
    onHostConnected() {
      if (options.isConnected()) {
        for (const button of body.querySelectorAll("[data-share]")) button.hidden = false;
      }
    },
    dispose: reset,
    onDeactivate() {
      preparation?.controller.abort();
      interrupt();
      clearTimeout(pickerTimer);
      clearTimeout(warmTimer);
      release(key);
      pick = resetPicker(pick);
      if (notice.querySelector("a")) warn();
      if (job) stop();
      body.querySelectorAll("video,audio").forEach((m) => m.pause?.());
    },
  };
}
