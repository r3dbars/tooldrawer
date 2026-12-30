// The space bar plays and pauses the open tool. It keeps its own job where the person
// types, in a menu, and on a button or link with a focus ring. A slider has no use for it.
// A tool that handles the key itself, as Text to Speech and an editable transcript do,
// goes first. Loading this file is enough. The website does so before anything can play.
const OWN = "textarea,select,video,audio,[contenteditable],input:not([type=range]),:is(a,button,summary):focus-visible";

window.addEventListener("keydown", e => {
  if (e.key !== " " || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey ||
      e.target.matches?.(OWN) || document.querySelector("dialog[open],.modal-open")) return;
  const play = [...document.querySelectorAll("#tool-panels button:enabled:not([inert] *)")].find(key =>
    /^(Play|Pause)( recording)?$/.test(key.ariaLabel) && key.getClientRects().length);
  if (!play) return;
  e.preventDefault();
  // The last key clicked still has the focus, but it was not pressed.
  e.target.removeAttribute?.("data-down");
  if (!e.repeat) play.click();
});
