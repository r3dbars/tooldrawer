import { begin, control, firstValue, inputGiven, metric, outcome, reportError, reporting, runReached } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";
import { canCompile, recordBlock } from "./capabilities.js";
import { hold, release } from "./warm.js";

function deferWarm(c = navigator.connection) {
  return !!(c?.saveData || (c?.effectiveType && c.effectiveType !== "4g" && /(^|-)2g$|3g/.test(c.effectiveType)));
}

import { el, button, line, resetPicker } from "./controls.js";
import { actionKey } from "../ui/components/controls.js";
// A tool that already reported its error at a more specific stage marks it
// so the drawer does not report the same failure twice.
const REPORTED = Symbol.for("td.reported");
// Plain words for the entry screen. Model names belong in How it works.
const DOWNLOAD_SIZE = {
  "OR-MBG": "44 MB",
};
export function downloadHint(tool) {
  const size = String(tool.size || DOWNLOAD_SIZE[tool.model] || "").replace(/^~\s*/, "");
  if (!size) return undefined;
  if (!/\d/.test(size)) return "No download needed";
  return "First use downloads about " + size;
}

// What the person hands over, in their own words.
const INPUT_NOUN = {};
export function inputNoun(tool) {
  if (INPUT_NOUN[tool.id]) return INPUT_NOUN[tool.id];
  const accept = String(tool.accept || "");
  if (accept.includes("audio")) return "recording";
  if (/^video\/\*$/.test(accept)) return "video";
  if (/^image\//.test(accept) && !/pdf|text|csv|video/.test(accept)) return "photo";
  if (/pdf|text|\.md/.test(accept)) return "document";
  return "file";
}
export function privacyLine(tool) {
  const noun = inputNoun(tool);
  return "Your " + noun + (/s$/.test(noun) ? " stay" : " stays") + " on this device";
}

// The warm worker each tool's jobs use. While the tool is open, it loads the
// runtime and, from weights this device already cached, the model itself.
const warm = { upscale: "upscale", cutout: "cutout" };

export function mountDrawer(tool, options) {
  const { container, onStatus } = options;
  let pick = el("input"), pickerTimer, warmTimer;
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
  const studio = el("div", "studio"),
    hero = clean ? actionKey(tool.pick, { primary: true }) : button("", choose),
    face = el("div", clean ? "intake clean-intake" : "intake"),
    body = el("div", "output"),
    notice = el("div", "note"),
    progress = el("progress"),
    cancel = button("Cancel", () => {
      ctl("studio.cancel");
      stop();
    }),
    retry = button("Retry", null),
    clear = button("Start over", clean ? () => {
      outcome("audio_control", tool.id)("start_over");
      reset();
      hero.focus();
    } : () => {
      ctl("studio.start_over");
      reset();
    });
  pick.type = "file";
  pick.accept = tool.accept;
  pick.multiple = false;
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
    const modelSize = downloadHint(tool);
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
  let job,
    urls = [],
    disposers = [],
    edited = false,
    paste,
    prefilled,
    mode;
  const view = () => {
    const busy = !!job;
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
    activity.hidden = info.hidden && retry.hidden;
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
  function reset(preserveInput = false) {
    container.querySelector(".td-feedback")?.remove();
    job?.abort();
    job = retry.onclick = null;
    if (preserveInput !== true) edited = false;
    for (const f of disposers) f();
    disposers = [];
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
    body.querySelectorAll("video,audio").forEach((m) => {
      m.pause();
      m.removeAttribute("src");
      m.load();
    });
    if (paste && preserveInput !== true) {
      paste.value = "";
      paste.oninput();
    }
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
    let done = false;
    signal.onabort = () => {
      finish("cancelled", heard());
      for (const url of urls.splice(start)) URL.revokeObjectURL(url);
    };
    const ctx = {
      ...options,
      get activation() { return activation; },
      tool,
      body,
      signal,
      mode: mode?.value,
      run,
      measure(check, items, issues = 0) {
        const n = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 1e6;
        if (!signal.aborted && typeof check === "string" && n(items) && n(issues))
          quality("checked", { check, items, issues });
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
      status(message, fraction) {
        signal.throwIfAborted();
        if (job !== local) return;
        notice.textContent = message;
        if (fraction == null) progress.removeAttribute("value");
        else progress.value = fraction;
      },
      show(...nodes) {
        signal.throwIfAborted();
        face.hidden = true;
        body.replaceChildren(...nodes);
        // The first rendered result after the person's input.
        valueShown(ctx);
      },
    };
    if (!reporting()) ctx.measure = undefined;
    ctx.status("Opening locally…");
    view();
    try {
      await work(ctx);
      signal.throwIfAborted();
      valueShown(ctx);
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
        else if (e?.name === "EncodingError") {
          notice.textContent = e.message;
          retry.onclick = () => hero.click();
        } else if (!face.hidden && e?.code === "too_large") {
          notice.textContent = e.message;
          retry.onclick = null;
        } else if (!face.hidden && /^(NotReadable|NotFound|NotAllowed|Security)Error$/.test(e?.name))
          unavailable("Reselect your file or open ");
        else if ((typeof __SITE_BUILD__ !== "undefined" || typeof __PANEL_BUILD__ !== "undefined") && /dynamically imported module|Importing a module script failed/i.test(e?.message))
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
    if (!sample && !files?.length) return job || face.hidden ? undefined : unavailable();
    if (files.length > 1 && !pick.multiple) return warn("Choose one file at a time.");
    if ([...files].some((f) => !f?.size)) return warn("Empty file. Choose another copy.");
    if ((clean || tool.id === "redact") && face.hidden && !job)
      return warn("Choose Start over before opening another file.");
    if (job || face.hidden) reset(pasted);
    retry.onclick = null;
    retry.onclick = () => {
      if (face.hidden) reset(true);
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
      const file = files[0];
      switch (tool.id) {
        case "upscale":
          return (await import("./photos.js")).upscale(ctx, file);
        case "cutout":
          return (await import("./local-vision.js")).cutout(ctx, file);
        case "clean-audio":
          return (await import("./sound.js")).soundTool(ctx, file);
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
    acceptFiles,
    applyInput({ text }, { host = false } = {}) {
      if (!paste || typeof text !== "string" || !text) return false;
      const replace = () => {
        paste.value = text;
        prefilled = host ? text : undefined;
        paste.oninput();
      };
      if (!edited && !job && !face.hidden) {
        replace();
        return true;
      }
      // Replayed host input cannot discard a review. An explicit handoff
      // from another panel lets the user decide which document to keep.
      if (host || document.querySelector("dialog[open]")) return false;
      const dialog = el("dialog", "host-save");
      dialog.setAttribute("aria-label", "Replace current document?");
      const content = el("div", "studio");
      const keep = button("Keep current", () => {
        ctl("studio.replace_keep");
        dialog.close();
      });
      const accept = button("Replace document", () => {
        ctl("studio.replace_accept");
        reset();
        replace();
        dialog.close("replaced");
      }, true);
      content.append(el("div", "note", "Replace the current document and its edits with the extracted text?"), line(keep, accept));
      dialog.append(content);
      dialog.onclose = () => {
        dialog.remove();
        if (dialog.returnValue === "replaced" && !container.hidden) paste.focus();
      };
      document.body.append(dialog);
      dialog.showModal();
      keep.focus();
    },
    onHashChange: syncSample,
    onActivate() {
      syncSample();
      view();
      clearTimeout(warmTimer);
      // Let the panel paint first. Skip on data saver and slow connections.
      const opened = activation, key = warm[tool.id];
      if (key) warmTimer = setTimeout(() => {
        if (opened !== activation || document.hidden || deferWarm() || !canCompile()) return;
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
