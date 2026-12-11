import { examples, assetBase } from "./examples.js";
import { documentTool, bookInput } from "./documents.js";
import { soundTool, narrate } from "./sound.js";
import { cutout } from "./local-vision.js";

import { el, button, line, editor, select } from "./controls.js";
export function mountDrawer(tool, options) {
  const { container, onStatusHtml } = options;
  const studio = el("div", "studio"),
    pick = el("input"),
    hero = button("", () => pick.click()),
    face = el("div", "intake"),
    body = el("div", "output"),
    notice = el("div", "note"),
    progress = el("progress"),
    cancel = button("Cancel", stop),
    clear = button("Start over", reset);
  pick.type = "file";
  pick.accept = tool.accept;
  pick.multiple = tool.id === "spreadsheet";
  pick.hidden = true;
  const art = el("img");
  art.alt = "";
  art.width = 116;
  art.height = 116;
  const label = el("span");
  label.append(el("strong", "", tool.pick), el("small", "", tool.formats));
  hero.className = "pick";
  hero.append(art, label, el("span", "plus", "+"));
  const info = el("div", "readout");
  info.setAttribute("role", "status");
  info.append(notice, progress);
  const fileName = el("span", "filename");
  const head = line(fileName, clear);
  face.append(hero);
  studio.append(pick, face, head, body, info, cancel);
  container.append(studio);
  let job,
    urls = [],
    disposers = [],
    paste,
    mode;
  const view = (busy = false) => {
    head.hidden = !face.hidden;
    clear.hidden = !body.childElementCount && !face.hidden;
    progress.hidden = cancel.hidden = !busy;
    face.inert = body.inert = busy;
    info.hidden = !busy && !notice.textContent;
    onStatusHtml("<b>" + tool.model + "</b> · " + (busy ? "Working" : "Local"));
  };
  function stop() {
    job?.abort();
    job = null;
    notice.textContent = "Stopped. You can try again.";
    view();
  }
  function reset() {
    stop();
    for (const f of disposers) f();
    disposers = [];
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
    body.querySelectorAll("video,audio").forEach((m) => {
      m.pause();
      m.removeAttribute("src");
      m.load();
    });
    if (paste) {
      paste.value = "";
      paste.oninput();
    }
    face.hidden = false;
    body.replaceChildren();
    fileName.textContent = "";
    notice.textContent = "";
    view();
  }
  async function run(work) {
    if (job) return;
    const local = (job = new AbortController()),
      signal = local.signal;
    const ctx = {
      ...options,
      tool,
      body,
      signal,
      mode: mode?.value,
      run,
      cleanup(f) {
        disposers.push(f);
      },
      url(blob) {
        signal.throwIfAborted();
        const url = URL.createObjectURL(blob);
        urls.push(url);
        return url;
      },
      status(message, fraction) {
        signal.throwIfAborted();
        notice.textContent = message;
        if (fraction == null) progress.removeAttribute("value");
        else progress.value = fraction;
      },
      show(...nodes) {
        signal.throwIfAborted();
        face.hidden = true;
        body.replaceChildren(...nodes);
        head.hidden = false;
        clear.hidden = false;
      },
    };
    ctx.status("Opening locally…");
    view(true);
    try {
      await work(ctx);
      signal.throwIfAborted();
      notice.textContent = "";
      options.onResult?.();
      options.onCacheChanged?.();
    } catch (e) {
      if (!signal.aborted) {
        console.warn("ToolDrawer", tool.id, e.name);
        notice.textContent = e.message?.slice(0, 180) || "Could not open this file. Try another format.";
      }
    } finally {
      if (job === local) {
        job = null;
        view();
      }
    }
  }
  const acceptFiles = (files, sample = false) => {
    if (job || (!sample && !files.length)) return;
    if (files.length > 1 && !pick.multiple) {
      notice.textContent = "Choose one file at a time.";
      view();
      return;
    }
    const draft = paste?.value;
    reset();
    if (draft) {
      paste.value = draft;
      paste.oninput();
    }
    fileName.textContent = files.length > 1 ? files.length + " files" : files[0]?.name || "";
    run(async (ctx) => {
      if (sample) {
        ctx.status("Opening example…");
        files = await examples(tool.id, ctx);
        ctx.signal.throwIfAborted();
        fileName.textContent = files.length > 1 ? "Sample receipts" : files[0].name;
      }
      const file = files[0];
      switch (tool.id) {
        case "cutout":
          return cutout(ctx, file);
        case "audiobook":
          return bookInput(ctx, file, narrate);
        case "clip":
        case "caption":
        case "clean-audio":
          return soundTool(ctx, file);
        default:
          return documentTool(ctx, files);
      }
    });
  };
  if (tool.id === "redact" || tool.id === "audiobook") {
    paste = editor("", tool.id === "redact" ? "Or paste text to redact…" : "Or paste an article to narrate…");
    const use = button(
      tool.id === "redact" ? "Review text" : "Set up chapters",
      () => {
        if (paste.value.trim())
          acceptFiles([new File([paste.value], "Pasted text.txt", { type: "text/plain" })]);
      },
      true,
    );
    paste.oninput = () => (use.disabled = !paste.value.trim());
    paste.oninput();
    face.append(paste, line(use));
  }
  if (tool.id === "spreadsheet") {
    mode = select("Layout", { receipts: "Receipts & invoices", table: "Photographed table" });
    face.prepend(line(el("span", "note", "Layout"), mode));
  }
  const sample = button("Try a sample", () => acceptFiles([], true));
  sample.className = "example";
  face.insertBefore(sample, hero.nextSibling);
  pick.onchange = () => {
    if (pick.files.length) acceptFiles([...pick.files]);
    pick.value = "";
  };
  view();
  return {
    acceptFiles,
    applyInput({ text }) {
      if (paste && text && !job && !face.hidden) {
        paste.value = text;
        paste.oninput();
      }
    },
    onActivate() {
      if (!art.hasAttribute("src")) art.src = assetBase + "/art/" + tool.art + ".webp";
      view(!!job);
    },
    onDeactivate() {
      if (job) stop();
      body.querySelectorAll("video,audio").forEach((m) => m.pause());
    },
  };
}
