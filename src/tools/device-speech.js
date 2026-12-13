import { buildVoiceWebUrl } from "../voice-url.js";
import { button } from "./controls.js";

// SpeechSynthesis may list network services. Only offer voices the device
// explicitly identifies as local. Never substitute a voice on a WAV request.
export function deviceSpeech(panel, { draft, retry, browserLink, narrator, chatDraft, voiceLinkOpener }) {
  const preview = panel.querySelector(".preview");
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
    note.textContent = "For a Kokoro WAV, copy your text and open Voice in your browser.";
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
        note.textContent = "Couldn’t open the draft. Copy your text and open Voice in your browser.";
      }
    });
    note.textContent = "For a WAV, open Voice in your browser with " + name + ". The link includes your chat draft.";
    browser.replaceChildren(open);
  }
  let synth, current, timer;
  try { synth = window.speechSynthesis; } catch {}
  function localVoice() {
    try {
      const voices = synth.getVoices().filter(v => v.localService === true && /^en([-_]|$)/i.test(v.lang));
      return voices.find(v => v.default) || voices[0];
    } catch { return null; }
  }
  function refresh() {
    if (panel.hidden || current) return;
    const voice = localVoice();
    preview.hidden = !voice || !window.SpeechSynthesisUtterance;
    preview.disabled = !draft().trim();
    if (!preview.hidden) preview.textContent = "Listen with " + voice.name + " on this device";
  }
  function stop() {
    clearTimeout(timer);
    if (!current) return;
    current = null;
    try { synth.cancel(); } catch {}
    refresh();
  }
  function reset() {
    stop();
    if (!panel.hidden) handoff();
    refresh();
  }
  preview.onclick = () => {
    if (current) return reset();
    const voice = localVoice();
    if (!voice || !draft().trim()) return refresh();
    let say;
    try { say = current = new SpeechSynthesisUtterance(draft()); } catch {
      note.textContent = "This device couldn’t start speech. Copy your text and open Voice in your browser.";
      return;
    }
    say.voice = voice;
    say.lang = voice.lang;
    preview.textContent = "Stop preview";
    function failed() {
      if (current !== say) return;
      stop();
      note.textContent = "Device playback failed. Copy your text and open Voice for playback and WAV.";
    }
    timer = setTimeout(failed, 5000);
    say.onstart = () => { if (current === say) clearTimeout(timer); };
    say.onerror = failed;
    say.onend = () => {
      if (current !== say) return;
      current = null;
      clearTimeout(timer);
      refresh();
    };
    try { synth.speak(say); } catch { failed(); }
  };
  panel.querySelector(".retry").onclick = () => {
    stop();
    retry();
  };
  synth?.addEventListener("voiceschanged", refresh);
  window.addEventListener("pagehide", stop);
  return { reset, stop, dispose() {
    stop();
    synth?.removeEventListener("voiceschanged", refresh);
    window.removeEventListener("pagehide", stop);
  } };
}
