import { getAudioContext, setupSound } from "../sfx.js";
import { playTone } from "./tones.js";
import { needsQuiet } from "./quiet.js";
import { soundButton } from "../components/header.js";

// The tool shell already owns its speaker, player keys and drawer clicks.
const handled = [
  "#sound",
  "#toolSwitch",
  ".dr-item",
  "[data-cat]",
  "[data-drawer-reset]",
  "#clearCacheBtn",
  ".tx-actions button",
  '[data-panel="voice"] :is(button,summary)',
  "#voiceModes button",
  ".transport button",
  "#demo .play",
  "#demo [aria-label^=Play]",
  "#demo [aria-label^=Pause]",
  "#tx-recBtn",
  "#tx-play",
  "#demo .art",
  ".playback button.round",
  "[data-copy]",
  "[data-copy-prompt]",
  "[data-copy-on-open]",
  "[data-snippet]",
].join(",");

export function installFeedback(mount) {
  if (mount) {
    mount.insertAdjacentHTML("beforeend", soundButton({ className: "td-sound" }));
    setupSound({ defaultOn: true, volume: 0.6 });
  }
  let last = -Infinity;
  const cue = (kind) => {
    const time = performance.now();
    if (!navigator.userActivation?.hasBeenActive || document.hidden || time - last < 55 || needsQuiet())
      return;
    const ctx = getAudioContext();
    if (!ctx) return;
    last = time;
    if (ctx.state === "running") playTone(ctx, kind);
    else
      ctx
        .resume()
        .then(() => {
          if (
            last === time &&
            performance.now() - time < 140 &&
            !needsQuiet() &&
            document.documentElement.dataset.sound === "on"
          )
            playTone(ctx, kind);
        })
        .catch(() => {});
  };
  document.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted) return;
      const control = event.target.closest('button,summary,[data-signature],a[href^="#"]');
      if (!control || control.matches(handled) || control.closest('[aria-disabled="true"]')) return;
      if (control.matches("summary")) cue(control.parentElement.open ? "close" : "open");
      else if (control.matches("[data-close]")) cue("close");
      else if (control.matches('[aria-haspopup=dialog],[data-search],[data-open-add],a[href^="#add"]'))
        cue("open");
      else if (control.matches("[aria-pressed],[role=tab],[data-step]")) cue("select");
      else cue("tap");
    },
    true,
  );
  return cue;
}
