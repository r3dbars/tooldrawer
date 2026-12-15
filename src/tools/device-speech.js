import { buildVoiceWebUrl } from "../voice-url.js";
import { button } from "./controls.js";

const EN_LANG_RE = /^en([-_]|$)/i;

// SpeechSynthesis may list network services. Only offer voices the device
// explicitly identifies as local. Never substitute a voice on a WAV request.
export function deviceSpeech(panel, { draft, retry, browserLink, narrator, chatDraft, voiceLinkOpener }) {
  const note = panel.querySelector(".instructions");
  const browser = panel.querySelector(".browser");
  let revision = 0;
  // A host can see the entire open-link URL, including its fragment. Only
  // offer a prefill for text already supplied by that host. Never pass edits.
  function handoff() {
    const token = ++revision;
    const web = browserLink();
    const openVoiceLink = voiceLinkOpener();
    const { id, name } = narrator();
    const original = chatDraft();
    const url = new URL(buildVoiceWebUrl(web.origin, original, id));
    if (openVoiceLink) web.href = url.origin + url.pathname + url.search;
    browser.replaceChildren(web);
    note.textContent = "To save audio, copy your text and open Text to Speech in your browser.";
    if (!openVoiceLink || !url.hash || draft() !== original) return;
    const open = button("Open with draft in browser", async () => {
      if (token !== revision || draft() !== original) return;
      stop();
      open.disabled = true;
      try {
        const result = await openVoiceLink(url.href);
        if (result && !result.isError) return;
      } catch { /* Keep the plain URL and the draft available. */ }
      finally { open.disabled = false; }
      if (token === revision) {
        browser.replaceChildren(web);
        note.textContent = "Couldn’t open the draft. Copy your text and open Text to Speech in your browser.";
      }
    });
    note.textContent = "For a WAV, open Text to Speech in your browser with " + name + ". The link includes your chat draft.";
    browser.replaceChildren(open);
  }
  const player = localPreview(panel, draft, handoff);
  panel.querySelector(".retry").onclick = () => {
    player.stop();
    retry();
  };
  return player;
}

export function localPreview(panel, draft, handoff, finished) {
  const preview = panel.querySelector(".preview");
  const note = panel.querySelector(".instructions");
  let synth, current, timer, cachedVoice, lastLabel;
  try { synth = window.speechSynthesis; } catch {}
  function localVoice() {
    if (cachedVoice) return cachedVoice;
    try {
      const voices = synth.getVoices();
      let first = null;
      for (let i = 0; i < voices.length; i++) {
        const v = voices[i];
        if (v.localService === true && EN_LANG_RE.test(v.lang)) {
          if (v.default) return (cachedVoice = v);
          if (!first) first = v;
        }
      }
      return (cachedVoice = first);
    } catch { return null; }
  }
  function refresh() {
    if (panel.hidden || current) return;
    const voice = localVoice();
    const hide = !voice || !window.SpeechSynthesisUtterance;
    preview.hidden = hide;
    preview.disabled = !draft().trim();
    if (!hide) {
      const label = finished
        ? "Preview with " + voice.name
        : "Listen with " + voice.name + " on this device";
      if (lastLabel !== label) preview.textContent = lastLabel = label;
    }
  }
  function onVoicesChanged() {
    cachedVoice = null;
    refresh();
  }
  function stop() {
    clearTimeout(timer);
    if (!current) return;
    current = null;
    try { synth.cancel(); } catch {}
    finished?.();
    refresh();
  }
  function reset() {
    stop();
    if (!panel.hidden) handoff?.();
    refresh();
  }
  preview.onclick = () => {
    if (current) return reset();
    const voice = localVoice();
    if (!voice || !draft().trim()) return refresh();
    if (finished) note.textContent = "";
    let say;
    try { say = current = new SpeechSynthesisUtterance(draft()); } catch {
      note.textContent = finished ? "Press Play to use your selected voice." : "This device couldn’t start speech. Copy your text and open Text to Speech in your browser.";
      return;
    }
    say.voice = voice;
    say.lang = voice.lang;
    preview.textContent = lastLabel = "Stop preview";
    function failed() {
      if (current !== say) return;
      stop();
      note.textContent = finished ? "Press Play to use your selected voice." : "Device playback failed. Copy your text and open Text to Speech for playback and WAV.";
    }
    timer = setTimeout(failed, 5000);
    say.onstart = () => { if (current === say) clearTimeout(timer); };
    say.onerror = failed;
    say.onend = () => {
      if (current !== say) return;
      current = null;
      clearTimeout(timer);
      finished?.();
      refresh();
    };
    try { synth.speak(say); } catch { failed(); }
  };

  synth?.addEventListener("voiceschanged", onVoicesChanged);
  window.addEventListener("pagehide", stop);
  return { reset, stop, refresh, get playing() { return !!current; }, dispose() {
    stop();
    synth?.removeEventListener("voiceschanged", onVoicesChanged);
    window.removeEventListener("pagehide", stop);
  } };
}
