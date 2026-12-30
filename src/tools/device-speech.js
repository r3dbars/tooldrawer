import { buildVoiceWebUrl } from "../voice-url.js";
import { button, copyFocus, copyResult } from "./controls.js";
import { reportError } from "../ui/metrics.js";

// SpeechSynthesisErrorEvent.error is a fixed browser enum. Map it to a bounded
// code with a fixed message. Never pass the utterance or the voice name.
const SYNTH_CODES = {
  "canceled": "cancelled", "interrupted": "cancelled", "audio-busy": "busy",
  "audio-hardware": "audio_context_failed", "network": "fetch_failed",
  "synthesis-unavailable": "not_supported", "synthesis-failed": "inference_failed",
  "language-unavailable": "not_supported", "voice-unavailable": "not_supported",
  "text-too-long": "too_large", "invalid-argument": "invalid_state", "not-allowed": "autoplay_blocked",
};
const DEVICE = { tool: "voice", model_id: "device_speech" };
function fixedError(message, code, name) {
  const error = new Error(message);
  error.code = code;
  if (name) error.name = name;
  return error;
}
export function synthesisError(event) {
  const kind = typeof event?.error === "string" && SYNTH_CODES[event.error] ? event.error : "other";
  return fixedError("Speech synthesis failed: " + kind, SYNTH_CODES[kind] || "unknown");
}
function report(stage, error) {
  try { reportError(stage, error, DEVICE); } catch {}
}
let voicesFailed = false;

// SpeechSynthesis may list network services. Only offer voices the device
// explicitly identifies as local. Never substitute a voice on a WAV request.
export function deviceSpeech(panel, { article = false, track, draft, splitSentences, browserLink, narrator, chatDraft, voiceLinkOpener }) {
  const note = panel.querySelector(".instructions");
  const browser = panel.querySelector(".browser");
  let revision = 0;
  // A host can see the entire open-link URL, including its fragment. Only
  // offer a prefill for text already supplied by that host. Never pass edits.
  function handoff() {
    const token = ++revision;
    panel.querySelector(".copy-draft")?.remove();
    const openVoiceLink = voiceLinkOpener();
    const { id, name } = narrator();
    const original = chatDraft();
    // The result can arrive while the button is visible or the host is
    // opening the link. Use the current audit mark at each handoff.
    function destination() {
      const web = browserLink();
      const url = new URL(buildVoiceWebUrl(web.origin, original, id, { article, audit: web.search }));
      if (openVoiceLink) web.href = url.origin + url.pathname + url.search;
      return { web, url };
    }
    const { web, url } = destination();
    browser.replaceChildren(web);
    note.textContent = "To save audio, copy your text and open Text to Speech in your browser.";
    function offerCopy() {
      const copy = button("Copy text", async () => {
        const text = draft();
        const current = () => !panel.hidden && token === revision && text === draft();
        if (!current() || copy.disabled) return;
        copy.disabled = true;
        try {
          await copyResult(text, "script", copyFocus(copy), current);
          if (current()) copy.textContent = "Copied";
        } catch {
          if (current()) copy.textContent = "Select the text above to copy";
        } finally { copy.disabled = false; }
      });
      browser.before(copy);
      copy.classList.add("copy-draft");
      if (copy.dataset) copy.dataset.tdControl = "voice.device_copy_text";
    }
    if (!openVoiceLink || !url.hash || draft() !== original) return offerCopy();
    const open = button(article ? "Open article in browser" : "Open with draft in browser", async () => {
      if (token !== revision || draft() !== original) return;
      const current = destination().url;
      if (!current.hash) return handoff();
      player.stop();
      open.disabled = true;
      try {
        const result = await openVoiceLink(current.href);
        if (result && !result.isError) return;
        report("host", fixedError("Host did not open the voice link", "host_refused"));
      } catch (error) {
        // Keep the plain URL and the draft available.
        report("host", error);
      } finally { open.disabled = false; }
      if (token === revision) {
        browser.replaceChildren(destination().web);
        offerCopy();
        note.textContent = "Couldn’t open the draft. Copy your text and open Text to Speech in your browser.";
      }
    });
    if (open.dataset) open.dataset.tdControl = article ? "voice.device_open_article" : "voice.device_open_draft";
    if (article) open.classList.add("primary");
    note.textContent = article ? "The link includes the text from your chat. Tap Play in the browser to hear " + name + "." : "For a WAV, open Text to Speech in your browser with " + name + ". The link includes your chat draft.";
    browser.replaceChildren(open);
  }
  const player = localPreview(panel, draft, handoff, undefined, splitSentences, track);
  const dispose = player.dispose;
  player.dispose = () => { revision++; dispose(); };
  return player;
}

export function localPreview(panel, draft, handoff, finished, split = text => [text], track) {
  const preview = panel.querySelector(".preview");
  const note = panel.querySelector(".instructions");
  let synth, current, timer, interrupted, session;
  if (preview.dataset) preview.dataset.tdControl ||= "voice.device_listen";
  try { synth = window.speechSynthesis; } catch {}
  function localVoice() {
    try {
      const voices = synth.getVoices().filter(v => v.localService === true && /^en([-_]|$)/i.test(v.lang));
      return voices.find(v => v.default) || voices[0];
    } catch (error) {
      if (!voicesFailed) report("playback", error);
      voicesFailed = true;
      return null;
    }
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
  function listen() {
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
      timer = setTimeout(() => failed(fixedError("Speech synthesis did not start", "timeout", "TimeoutError")), 5000);
      say.onstart = () => {
        if (current !== say) return;
        clearTimeout(timer);
        if (!began) session?.play("started");
        began = true;
        // A call or audio interruption can leave an utterance without an end event.
        timer = setTimeout(() => { if (current === say) failed(fixedError("Speech synthesis stalled", "stalled")); }, 10000 + say.text.length * 160);
      };
      say.onerror = event => { if (current === say) failed(synthesisError(event)); };
      say.onend = () => {
        if (current !== say) return;
        clearTimeout(timer);
        current = null;
        if (text === draft() && index < parts.length) {
          try { next(); } catch (error) { failed(error); }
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
    function failed(error) {
      report("playback", error || fixedError("Speech synthesis failed", "unknown"));
      session?.play(began ? "interrupted" : "blocked");
      session?.finish("failed");
      session = null;
      if (!finished && text === draft()) interrupted = { text, index: Math.max(0, index - 1) };
      stop();
      refresh();
      note.textContent = finished ? "Press Play to use your selected voice." : "Playback stopped. Continue from this sentence or open the text in your browser.";
    }
    if (!parts.length) return failed(fixedError("Nothing to speak", "empty_input"));
    try { next(); } catch (error) { failed(error); }
  }

  function attach() {
    if (preview.onclick) return;
    preview.onclick = listen;
    synth?.addEventListener("voiceschanged", refresh);
    window.addEventListener("pagehide", stop);
  }
  attach();
  return { attach, reset, stop, refresh, get playing() { return !!current; }, dispose() {
    if (!preview.onclick) return;
    preview.onclick = null;
    stop();
    synth?.removeEventListener("voiceschanged", refresh);
    window.removeEventListener("pagehide", stop);
  } };
}
