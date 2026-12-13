import { boot } from "./app.js";
let active;

// The first guide is server-rendered. Fetch other guides only on a switch.
async function syncPage(id) {
  active = id;
  const guide = document.getElementById("tool-guide");
  if (!guide) return;
  guide.hidden = guide.dataset.tool !== id;
  if (!guide.hidden) return;
  const src = "/guides.js?v=__GUIDE_VERSION__";
  const module = await import(src).catch(() => null);
  if (active !== id) return;
  if (!module) {
    document.title = id + " | ToolDrawer";
    return;
  }
  module.updateGuide(guide, id);
}

async function mountTabAudio(options) {
  if (!navigator.mediaDevices?.getDisplayMedia || !window.MediaRecorder ||
      !/Chrome\//.test(navigator.userAgent) || /Android/.test(navigator.userAgent)) return;
  return (await import("./tab-audio.js")).mountTabAudio(options);
}

boot(null, { syncPage, mountTabAudio });
