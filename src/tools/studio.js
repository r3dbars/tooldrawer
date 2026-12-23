import { allowDownload, downloadMB } from "./model-storage.js";
import { processingMeter, showTransfer } from "../ui/components/model-progress.js";
import { begin, control, firstValue, inputGiven, metric, outcome, reportError, reporting, runReached } from "../ui/metrics.js";
import { canCompile, loadsEarly, recordBlock } from "./capabilities.js";
import { hold, release } from "./warm.js";
import { canEditVideo } from "./edit-video/support.js";
import { canReframeVideo } from "./reframe-video/support.js";

function deferWarm(c = navigator.connection) {
  return !!(c?.saveData || (c?.effectiveType && c.effectiveType !== "4g" && /(^|-)2g$|3g/.test(c.effectiveType)));
}

import { el, button, line, resetPicker } from "./controls.js";
import { actionKey } from "../ui/components/controls.js";
// A tool that already reported its error at a more specific stage marks it
// so the drawer does not report the same failure twice.
const REPORTED = Symbol.for("td.reported");
// Plain words for the entry screen. Model names belong in How it works.
export function downloadHint(tool) {
  const size = String(tool.size || "");
  if (!size) return undefined;
  if (!/\d/.test(size)) return "No download needed";
  return "First use downloads about " + size;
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
const leftovers = {
  "edit-video": ["edited-videos", async () => (await import("./edit-video.js")).clearLeftovers()],
  "add-captions": ["edited-videos", async () => (await import("./edit-video.js")).clearLeftovers()],
  "reframe-video": ["reframed-videos", async () => (await import("./reframe-video.js")).clearReframeLeftovers()],
};
async function clearLeftovers([name, clear]) {
  try {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
    for await (const _ of folder.keys()) return await clear();
  } catch { /* No storage here, or nothing in it. */ }
}

// Whether this browser can read and write video. Checked before a video is chosen.
const videoSupport = { "edit-video": canEditVideo, "add-captions": canEditVideo, "reframe-video": canReframeVideo };

// The warm worker each tool's jobs use. While the tool is open, it loads the
// runtime and, from weights this device already cached, the model itself.
const warm = { upscale: "upscale", cutout: "cutout" };

export function mountDrawer(tool, options) {
  const { container, onStatus } = options;
  let preparation, heldSpeech;
  let pick = el("input"), pickerTimer, warmTimer;
  // Clean Audio uses the Speech to Text intake: one line and a shared key.
  const videoTool = tool.category === "Video";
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
      reportError("ui", err, { tool: tool.id });
      unavailable();
    }
  }
  // Load this tool's model before there is a file, for the website's model
  // line (model-note.js). A job joins this load, and closing the tool stops it.
  // savedOnly: read the copy on this device and download nothing. Resolves true,
  // false when the model did not start, or undefined when it was not tried.
  const preloadModel = typeof __SITE_BUILD__ === "undefined" ? undefined : async (report, signal, savedOnly) => {
    const key = warm[tool.id];
    const captions = tool.id === "add-captions";
    if (job || preparation || (!clean && !key && !captions) || !canCompile()) return;
    if (captions && (savedOnly || !canEditVideo())) return;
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
      if (captions) {
        const { preloadCaptions } = await import("./edit-video/captions.js");
        const { held } = await preloadCaptions(ctx);
        ctx.signal.throwIfAborted();
        // An in-memory copy is ready only until consumed or the tool closes.
        if (held.size) {
          heldSpeech = held;
          return;
        }
      } else if (clean) {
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
      stop();
      // Cancel hides itself. Keep keyboard focus on the next step.
      (retry.hidden ? hero : retry).focus({preventScroll:true});
    }),
    retry = button("Retry", null),
    clear = button("Start over", clean ? () => {
      outcome("audio_control", tool.id)("start_over");
      reset();
      hero.focus();
    } : () => {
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
  // programmatic hero.click() (Retry after a decoding error) is not a press.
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
    label.append(el("small", "", tool.formats));
    // The website's shared model line covers the tools it lists. For any other
    // tool, say the size here, before someone commits to the download.
    const modelSize = (typeof __SITE_BUILD__ === "undefined" || !(tool.id in downloadMB)) && downloadHint(tool);
    if (modelSize) label.append(el("small", "", modelSize));
    hero.append(el("strong", "", tool.pick), label);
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
  // unsaved: set by a result that holds edits, through ctx.guard.
  let job, unsaved, asking = false, tidied = false,
    urls = [],
    disposers = [],
    brief;
  const view = () => {
    const busy = !!job;
    if (!busy) brief = clearTimeout(brief);
    retry.hidden = busy || !retry.onclick;
    head.hidden = !face.hidden && retry.hidden;
    progress.hidden = cancel.hidden = !busy;
    face.inert = busy;
    // A live run keeps its results usable, such as chapters playing while
    // the rest of a book renders. It locks its own inputs.
    body.inert = busy && !job.live;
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
    if (videoSupport[tool.id]?.() === false) {
      const verb = tool.id === "reframe-video" ? "reframe" : "edit";
      recordBlock(tool.id, "runtime-blocked");
      if (options.isStandalone()) warn(`This browser can't ${verb} video. Use Chrome on a computer.`);
      else unavailable(`This chat can't ${verb} video. Open `);
      return false;
    }
    if (options.isStandalone() || canCompile()) return true;
    recordBlock(tool.id, "wasm-blocked");
    unavailable("This chat blocks on-device processing. Open ");
    return false;
  }
  function stop() {
    job?.abort();
    job = null;
    warn(retry.onclick ? "Stopped. You can try again." : "Stopped.");
  }
  // Runs `go` at once, unless it would throw away edits nobody has saved. Then
  // the person decides, and keeping them changes nothing, Undo included. The
  // dialog works in chat frames, where window.confirm is often blocked. It
  // shares the save dialog's class, so switching tools closes it.
  function ifDiscarded(action, go) {
    if (asking) return;
    if (!unsaved?.()) return go();
    asking = true;
    const dialog = el("dialog", "host-save"), content = el("div", "studio"),
      message = el("div", "note", action + " and lose your edits? Save the " + inputNoun(tool) + " first to keep them.");
    dialog.setAttribute("aria-label", "Unsaved edits");
    message.id = tool.id + "-unsaved";
    dialog.setAttribute("aria-describedby", message.id);
    content.append(message, line(button("Keep editing", () => dialog.close()), button("Discard edits", () => dialog.close("discard"))));
    dialog.append(content);
    dialog.addEventListener("close", () => {
      asking = false;
      dialog.remove();
      if (dialog.returnValue === "discard") go();
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }
  function reset() {
    container.querySelector(".td-feedback")?.remove();
    job?.abort();
    job = retry.onclick = unsaved = null;
    for (const f of disposers) f();
    disposers = [];
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
    body.querySelectorAll("video,audio").forEach((m) => {
      m.pause();
      m.removeAttribute("src");
      m.load();
    });
    face.hidden = false;
    body.replaceChildren();
    fileName.textContent = "";
    notice.textContent = "";
    view();
  }
  async function run(work, source = "step", inputs, { live = false } = {}) {
    if (job) return;
    container.querySelector(".td-feedback")?.remove();
    const finish = begin(tool.id, source, inputs),
      quality = outcome("quality", tool.id);
    const local = (job = Object.assign(new AbortController(), { live })),
      signal = local.signal,
      start = urls.length;
    // A run that streamed speech reports its gaps (Audiobook chapters).
    const heard = () => ctx.continuity?.() || {};
    const meter = typeof __SITE_BUILD__ !== "undefined" ? processingMeter(notice, tool.id) : null;
    let done = false, presentResult;
    signal.onabort = () => {
      meter?.reset();
      finish("cancelled", heard());
      for (const url of urls.splice(start)) URL.revokeObjectURL(url);
    };
    const ctx = {
      ...options,
      get activation() { return activation; },
      tool,
      body,
      signal,
      run,
      measure(check, items, issues = 0) {
        const n = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 1e6;
        if (!signal.aborted && typeof check === "string" && n(items) && n(issues))
          quality("checked", { check, items, issues });
      },
      // `check` says whether the result holds edits that Start over or
      // another file would lose.
      guard(check) {
        if (!signal.aborted) unsaved = check;
      },
      cleanup(f) {
        if (signal.aborted) f();
        else disposers.push(f);
      },
      url(blob) {
        signal.throwIfAborted();
        const url = URL.createObjectURL(blob);
        urls.push(url);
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
          face.hidden = true;
          body.replaceChildren(...nodes);
          valueShown(ctx);
        };
        // Keep the intake in place through the final tick. Live results
        // (such as playable chapters) still appear as soon as they're ready.
        if (meter && !live) presentResult = present;
        else present();
      },
    };
    if (!reporting()) ctx.measure = undefined;
    ctx.status("Opening locally…");
    // On the website a GPU can finish a photo in a tenth of a second. Progress
    // that comes and goes that fast only flashes and moves the page twice, so
    // give a job a moment first. A message or a download already on screen stays.
    if (meter && activity.hidden && !preparation) brief = setTimeout(() => {
      brief = 0;
      view();
    }, 300);
    view();
    try {
      await work(ctx);
      signal.throwIfAborted();
      if (meter) {
        await meter.finish();
        signal.throwIfAborted();
      }
      if (presentResult) presentResult();
      else valueShown(ctx);
      retry.onclick = null;
      notice.textContent = "";
      finish("step_complete", {warm:ctx.warm, ...heard()});
      done = true;
      options.onResult?.();
      options.onCacheChanged?.();
    } catch (e) {
      if (!signal.aborted) {
        // A quick failure can beat the delayed preload. Let Retry start the
        // next load instead of failing again behind the error message.
        clearTimeout(warmTimer);
        const timedOut = e?.name === "TimeoutError" || e?.name === "VoiceFrameTimeout";
        const blocked = await import("./inference.js").then((m) => m.executionBlocked(e), (err) => {
          reportError("network", err, { tool: tool.id, err_site: "studio_runner" });
          return false;
        });
        if (signal.aborted || job !== local) return;
        try {
          if (!e?.[REPORTED]) {
            const stage = blocked ? "run"
              : e?.name === "EncodingError" ? "input_decode"
              : !face.hidden && /^(NotReadable|NotFound|NotAllowed|Security)Error$/.test(e?.name) ? "input_read"
              : /dynamically imported module|Importing a module script failed/i.test(e?.message) ? "network"
              : "run";
            reportError(stage, e, { tool: tool.id });
          }
        } catch {}
        // The stage the run reached (model load, inference, output) when the
        // page knows one; else whether a result had been shown.
        const reached = runReached(tool.id);
        finish(blocked ? "blocked" : timedOut ? "timeout" : "failed",
          {stage: reached && reached !== "work" ? reached : face.hidden ? "work" : "load", warm:ctx.warm}, e);
        local.abort();
        recordBlock(tool.id, blocked ? "runtime-blocked" : "processing");
        if (blocked) unavailable("Local processing blocked. Open ");
        else if (videoSupport[tool.id] && e?.code === "worker_failed" && !options.isStandalone())
          unavailable("Couldn’t process the video here. Retry or open ");
        else if (e?.name === "EncodingError") {
          notice.textContent = e.message;
          retry.onclick = () => hero.click();
        } else if (!face.hidden && (e?.code === "too_large" || e?.code === "unsupported_format")) {
          notice.textContent = e.message;
          retry.onclick = null;
        } else if (!face.hidden && /^(NotReadable|NotFound|NotAllowed|Security)Error$/.test(e?.name))
          unavailable("Reselect your file or open ");
        else if (typeof __SITE_BUILD__ !== "undefined" && /dynamically imported module|Importing a module script failed/i.test(e?.message))
          notice.textContent = "Could not load this tool. Check your connection, then choose Retry.";
        else notice.textContent = e?.message?.slice(0, 180) || "Could not open this file. Try another format.";
      }
    } finally {
      if (job === local) {
        job = null;
        view();
        // The pressed start button is gone and the result is no longer inert.
        // Put keyboard focus on the result a tool marks, not the page body.
        // A background frame also reports body as active. Focusing its result
        // would pull the visitor back to a panel they already scrolled past.
        if (done && !container.hidden && document.hasFocus() && document.activeElement === document.body)
          body.querySelector(clean ? ".round" : "[data-focus-result]")?.focus({preventScroll:true});
      }
    }
  }
  // Time to first value: a drawer's first rendered result. Never throws.
  const valueShown = (ctx) => firstValue(tool.id, "first_result", typeof ctx.warm === "boolean" ? { warm: ctx.warm } : {});
  // via: how the files arrived when the caller knows (drop, paste, prefill, other).
  const acceptFiles = (files, sample = false, pasted = false, again = false, via) => {
    if (!canOpen()) return;
    if (typeof __SITE_BUILD__ !== "undefined" && (clean || videoTool || warm[tool.id]) && !allowDownload(tool.id)) return;
    if (!sample && !files?.length) return job || face.hidden ? undefined : unavailable();
    if (files.length > 1 && !pick.multiple) return warn("Choose one file at a time.");
    if ([...files].some((f) => !f?.size)) return warn("Empty file. Choose another copy.");
    if (clean && face.hidden && !job)
      return warn("Choose Start over before opening another file.");
    if (unsaved?.()) return ifDiscarded("Open another " + inputNoun(tool), () => {
      reset();
      acceptFiles(files, sample, pasted, again, via);
    });
    if (job || face.hidden) reset();
    retry.onclick = null;
    retry.onclick = () => {
      if (face.hidden) reset();
      acceptFiles(files, sample, pasted, true, via);
    };
    inputGiven(tool.id, sample ? "sample" : via || (pasted ? "paste" : "file"), { keep: again });
    fileName.textContent = sample ? "Sample" : files.length > 1 ? files.length + " files" : files[0].name;
    run(async (ctx) => {
      if (sample) {
        ctx.status("Opening example…");
        files = await (await import("./examples.js")).examples(tool.id, ctx);
        ctx.signal.throwIfAborted();
        fileName.textContent = files[0].name;
      }
      // A file chosen mid-download takes over the same worker and progress.
      const pending = typeof __SITE_BUILD__ !== "undefined" && preparation;
      if (pending && tool.id === "add-captions" && files.length > 1) {
        // A video paired with timed words needs no transcription.
        pending.controller.abort();
      } else if (pending) {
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
      const file = files[0];
      switch (tool.id) {
        case "upscale":
          return (await import("./photos.js")).upscale(ctx, file);
        case "cutout":
          return (await import("./local-vision.js")).cutout(ctx, file);
        case "clean-audio":
          return (await import("./sound.js")).soundTool(ctx, file);
        case "edit-video":
          return (await import("./edit-video.js")).run(ctx, files);
        case "reframe-video":
          return (await import("./reframe-video.js")).runReframe(ctx, files);
        case "add-captions":
          if (heldSpeech) ctx.takeSpeech = () => {
            const files = heldSpeech;
            heldSpeech = undefined;
            return files;
          };
          return (await import("./edit-video/captions.js")).runCaptions(ctx, files);
        default:
          throw Object.assign(new Error("Unsupported tool."), { code: "not_supported" });
      }
    }, sample ? "sample" : via === "prefill" ? "prefill" : pasted ? "paste" : "file", {
      retry: again || undefined,
      files: sample || pasted ? undefined : Math.min(files.length, 1000),
      mb: sample ? undefined : Math.min(10000, Math.ceil(files.reduce((n, f) => n + f.size, 0) / 1e6)),
    });
  };
  // Homepage demo links arrive with #example; name the sample they promised.
  const promised = typeof __SITE_BUILD__ !== "undefined" && {
    cutout: "Cut out the daisy sample",
    upscale: "Upscale the butterfly sample",
    "clean-audio": "Clean the noisy clip sample",
  }[tool.id];
  const sample = button("Try a sample", () => {
    ctl("studio.sample");
    acceptFiles([], true);
  });
  const syncSample = () => {
    sample.textContent = promised && location.hash === "#example" ? promised : "Try a sample";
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
    if (files?.length) acceptFiles([...files], false, false, false, "drop");
  });
  view();
  return {
    get modelReady() { return !!heldSpeech; },
    get modelBusy() { return !!job; },
    preloadModel,
    async releaseModel() {
      heldSpeech = undefined;
      clearTimeout(warmTimer);
      activation++;
      const key = warm[tool.id];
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
      if (leftovers[tool.id] && !tidied) {
        tidied = true;
        // A download begun just before a reload may still be reading its file.
        setTimeout(clearLeftovers, 60000, leftovers[tool.id]);
      }
      clearTimeout(warmTimer);
      if (typeof __SITE_BUILD__ !== "undefined") {
        if (warm[tool.id]) hold(warm[tool.id]);
        return;
      }
      // Let the panel paint first. Skip on data saver and slow connections.
      const opened = activation, key = warm[tool.id];
      if (key) warmTimer = setTimeout(() => {
        if (opened !== activation || document.hidden || deferWarm() || !canCompile()) return;
        // A job is already loading the model. Keep its worker, not a second one.
        if (job) return hold(key);
        const failed = (err) => reportError("network", err, { tool: tool.id, err_site: "studio_warm" });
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
      heldSpeech = undefined;
      preparation?.controller.abort();
      activation++;
      clearTimeout(pickerTimer);
      clearTimeout(warmTimer);
      release(warm[tool.id]);
      pick = resetPicker(pick);
      if (notice.querySelector("a")) warn();
      if (job) stop();
      body.querySelectorAll("video,audio").forEach((m) => m.pause());
    },
  };
}
