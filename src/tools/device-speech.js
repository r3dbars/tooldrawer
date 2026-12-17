import { buildVoiceWebUrl } from "../voice-url.js";
import { button } from "./controls.js";

// SpeechSynthesis may list network services. Only offer voices the device
// explicitly identifies as local. Never substitute a voice on a WAV request.
export function deviceSpeech(panel, { article = false, track, draft, splitSentences, copyText, retry, browserLink, narrator, chatDraft, voiceLinkOpener }) {
  const note = panel.querySelector(".instructions");
  const browser = panel.querySelector(".browser");
  let revision = 0;
  // A host can see the entire open-link URL, including its fragment. Only
  // offer a prefill for text already supplied by that host. Never pass edits.
  function handoff() {
    const token = ++revision;
    panel.querySelector(".copy-draft")?.remove();
    const web = browserLink();
    const openVoiceLink = voiceLinkOpener();
    const { id, name } = narrator();
    const original = chatDraft();
    const url = new URL(buildVoiceWebUrl(web.origin, original, id, { article }));
    if (openVoiceLink) web.href = url.origin + url.pathname + url.search;
    browser.replaceChildren(web);
    note.textContent = "To save audio, copy your text and open Text to Speech in your browser.";
    function offerCopy() {
      const copy = button("Copy text", async () => {
        const copied = await copyText(draft());
        if (token === revision) copy.textContent = copied ? "Copied" : "Select the text above to copy";
      });
      browser.before(copy);
      copy.classList.add("copy-draft");
    }
    if (!openVoiceLink || !url.hash || draft() !== original) return offerCopy();
    const open = button(article ? "Open article in browser" : "Open with draft in browser", async () => {
      if (token !== revision || draft() !== original) return;
      player.stop();
      open.disabled = true;
      try {
        const result = await openVoiceLink(url.href);
        if (result && !result.isError) return;
      } catch { /* Keep the plain URL and the draft available. */ }
      finally { open.disabled = false; }
      if (token === revision) {
        browser.replaceChildren(web);
        offerCopy();
        note.textContent = "Couldn’t open the draft. Copy your text and open Text to Speech in your browser.";
      }
    });
    if (article) open.classList.add("primary");
    note.textContent = article ? "The link includes the text from your chat. Tap Play in the browser to hear " + name + "." : "For a WAV, open Text to Speech in your browser with " + name + ". The link includes your chat draft.";
    browser.replaceChildren(open);
  }
  const player = localPreview(panel, draft, handoff, undefined, splitSentences, track);
  panel.querySelector(".retry").onclick = () => {
    player.stop();
    retry();
  };
  return player;
}

export function localPreview(panel, draft, handoff, finished, split = text => [text], track) {
  const preview = panel.querySelector(".preview");
  const note = panel.querySelector(".instructions");
  let synth, current, timer, interrupted, session;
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
    if (interrupted && interrupted.text !== draft()) interrupted = null;
    if (!preview.hidden) preview.textContent = interrupted ? "Continue listening" : finished
      ? "Preview with " + voice.name
      : "Listen with " + voice.name + " on this device";
  }
  function stop() {
    clearTimeout(timer);
    if (!current) return;
    current = null;
    session?.finish("cancelled");
    session = null;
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
    // Send one bounded utterance at a time. Cancelled utterances may still
    // emit end events, so only the current one can advance the article.
    const text = draft();
    const parts = split(text);
    session = track?.();
    let began = false;
    let index = interrupted?.text === text ? interrupted.index : 0;
    interrupted = null;
    if (!finished) handoff?.();
    function next() {
      const say = new SpeechSynthesisUtterance(parts[index++]);
      current = say;
      say.voice = voice;
      say.lang = voice.lang;
      preview.textContent = parts.length > 1 ? "Stop listening" : "Stop preview";
      timer = setTimeout(failed, 5000);
      say.onstart = () => {
        if (current !== say) return;
        clearTimeout(timer);
        if (!began) session?.play("started");
        began = true;
        // A call or audio interruption can leave an utterance without an end event.
        timer = setTimeout(() => { if (current === say) failed(); }, 10000 + say.text.length * 160);
      };
      say.onerror = () => { if (current === say) failed(); };
      say.onend = () => {
        if (current !== say) return;
        clearTimeout(timer);
        current = null;
        if (text === draft() && index < parts.length) {
          try { next(); } catch { failed(); }
          return;
        }
        if (text === draft()) {
          session?.play("ended");
          session?.finish("ready");
        } else session?.finish("cancelled");
        session = null;
        finished?.();
        refresh();
      };
      synth.speak(say);
    }
    function failed() {
      session?.play(began ? "interrupted" : "blocked");
      session?.finish("failed");
      session = null;
      if (!finished && text === draft()) interrupted = { text, index: Math.max(0, index - 1) };
      stop();
      refresh();
      note.textContent = finished ? "Press Play to use your selected voice." : "Playback stopped. Continue from this sentence or open the text in your browser.";
    }
    if (!parts.length) return failed();
    try { next(); } catch { failed(); }
  };

  synth?.addEventListener("voiceschanged", refresh);
  window.addEventListener("pagehide", stop);
  return { reset, stop, refresh, get playing() { return !!current; }, dispose() {
    stop();
    synth?.removeEventListener("voiceschanged", refresh);
    window.removeEventListener("pagehide", stop);
  } };
}
