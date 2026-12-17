import { actionKey, flashDone, setProgressFill } from "../../src/ui/components/controls.js";
import { bindReviewPlayer, formatTime } from "../../src/ui/components/review.js";
import { setupSpeedKey, setupTapeKeys } from "../../src/ui/tape-keys.js";
import { setupSound } from "../../src/ui/sfx.js";
import { copyResult, save } from "../../src/tools/controls.js";

const id = name => document.getElementById(name);
setupSound({ defaultOn: true, volume: .85 });
setupTapeKeys();
function theme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  id("theme").setAttribute("aria-pressed", dark);
  id("theme").textContent = dark ? "☀" : "☾";
}
theme(matchMedia("(prefers-color-scheme: dark)").matches);
id("theme").onclick = () => theme(document.documentElement.dataset.theme !== "dark");
for (const name of ["compact", "wide"]) id(name).onclick = () => {
  document.body.classList.toggle("compact", name === "compact");
  for (const option of ["compact", "wide"]) id(option).setAttribute("aria-pressed", name === option);
};
id("toolSwitch").onclick = () => {
  id("toolSwitch").setAttribute("aria-expanded", true);
  id("toolDrawer").showModal();
};
id("toolDrawer").onclose = () => id("toolSwitch").setAttribute("aria-expanded", false);
const links = [...document.querySelectorAll("nav a")];
function markSection() {
  const atEnd = scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
  const active = atEnd ? links.at(-1) : links.findLast(link => document.querySelector(link.hash).getBoundingClientRect().top <= 155) || links[0];
  for (const link of links) {
    if (link === active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
addEventListener("scroll", markSection);
markSection();

const sample = bindReviewPlayer(id("sample-listen"), message => {
  id("playerStatus").classList.add("error");
  id("playerStatus").textContent = message;
});
const take = bindReviewPlayer(id("take-listen"), message => id("take-formats").textContent = message);
const play = id("demo-playBtn"), speed = id("demo-speed"), wav = id("demo-wavBtn");
setupSpeedKey(speed);
speed.onchange = () => sample.audio.playbackRate = +speed.value;

async function decode(blob) {
  const decoder = new OfflineAudioContext(1, 1, 16000);
  return decoder.decodeAudioData(await blob.arrayBuffer());
}
async function loadSample() {
  play.disabled = speed.disabled = wav.disabled = true;
  try {
    const response = await fetch("/examples/jfk.wav");
    if (!response.ok) throw new Error();
    const blob = await response.blob();
    const decoded = await decode(blob);
    sample.load(blob, decoded.duration);
    sample.waveform(decoded.getChannelData(0));
    play.onclick = () => id("sample-play").click();
    wav.onclick = () => {
      if (save(blob, "sample.wav")) flashDone(wav, id("playerStatus"));
    };
    speed.disabled = wav.disabled = false;
    play.disabled = id("capture").classList.contains("recording");
  } catch {
    id("playerStatus").classList.add("error");
    id("playerStatus").textContent = "Couldn’t load the sample. Reload to try again.";
  }
}
loadSample();
function updatePlay() {
  play.classList.toggle("is-playing", !sample.audio.paused);
  play.setAttribute("aria-label", sample.audio.paused ? "Play" : "Pause");
}
sample.audio.addEventListener("play", updatePlay);
sample.audio.addEventListener("pause", updatePlay);
sample.audio.addEventListener("play", () => take.audio.pause());
take.audio.addEventListener("play", () => sample.audio.pause());

// The gallery only reviews audio. The apps own their processing jobs.
const pick = id("take-pickBtn"), record = id("take-recBtn"), file = id("file");
const status = id("take-formats"), remove = id("remove");
let recorder, timer, revision = 0;
async function review(blob, label) {
  const request = ++revision;
  status.textContent = "Preparing audio…";
  try {
    const decoded = await decode(blob);
    if (revision !== request) return;
    take.load(blob, decoded.duration);
    take.waveform(decoded.getChannelData(0));
    status.textContent = label;
    remove.hidden = false;
  } catch {
    if (revision === request) status.textContent = "Couldn’t open this audio. Try another file.";
  }
}
pick.onclick = () => file.click();
file.onchange = () => {
  const source = file.files[0];
  if (source) review(source, source.name);
  file.value = "";
};
remove.onclick = () => {
  revision++;
  take.clearAudio();
  status.textContent = "Audio or video";
  remove.hidden = true;
  pick.focus();
};
function recording(active) {
  id("capture").classList.toggle("recording", active);
  play.disabled = active || !sample.audio.hasAttribute("src");
  pick.disabled = id("take-play").disabled = remove.disabled = active;
  id("take-listen").inert = active;
  record.setAttribute("aria-label", active ? "Stop recording" : "Start recording");
}
function release() {
  clearInterval(timer);
  recorder?.stream.getTracks().forEach(track => track.stop());
  recorder = null;
  recording(false);
}
record.onclick = async () => {
  if (recorder) {
    recorder.stop();
    release();
    return;
  }
  const request = ++revision;
  record.disabled = true;
  sample.audio.pause();
  take.audio.pause();
  recording(true);
  status.textContent = "Waiting for microphone…";
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({audio:true});
    if (request !== revision) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    recorder.onstop = event => {
      if (request !== revision) return;
      release();
      review(new Blob(chunks, { type: event.target.mimeType }), "Your recording");
    };
    recorder.start();
    const start = performance.now();
    status.textContent = "Recording 0:00";
    timer = setInterval(() => status.textContent = "Recording " + formatTime((performance.now() - start) / 1000), 500);
  } catch {
    stream?.getTracks().forEach(track => track.stop());
    release();
    status.textContent = "Microphone unavailable. Choose a file instead.";
  } finally {
    record.disabled = false;
  }
};
addEventListener("pagehide", () => {
  revision++;
  if (id("capture").classList.contains("recording")) status.textContent = "Recording cancelled";
  if (recorder?.state === "recording") recorder.stop();
  release();
  sample.audio.pause();
  take.audio.pause();
});

let progress;
function finish(message, retry = false) {
  clearInterval(progress);
  id("job-progDeck").hidden = true;
  id("job").hidden = false;
  id("job").textContent = message;
  id("job-recovery").hidden = !retry;
}
id("job-retry").onclick = id("run").onclick = () => {
  clearInterval(progress);
  id("job-recovery").hidden = id("job").hidden = true;
  id("job-progDeck").hidden = false;
  id("job-progLabel").textContent = "Transcribing…";
  let value = 0;
  const step = () => {
    setProgressFill(id("job-progFill"), ++value, id("job-progPct"));
    if (value === 100) finish("Transcript ready");
  };
  step();
  progress = setInterval(step, 50);
};
id("job-cancel").onclick = () => finish("Transcription cancelled", true);
id("interrupt").onclick = () => finish("Couldn’t download the speech model.", true);
id("empty").onclick = () => finish("No speech found. Try a clearer recording.");
id("job-discard").onclick = () => finish("Recording discarded");

const text = id("text"), copy = id("demo-copyBtn"), txt = id("demo-txtBtn");
const notice = id("exportStatus");
text.oninput = () => {
  copy.disabled = txt.disabled = !text.value.trim();
  notice.classList.remove("error");
  notice.textContent = "";
  for (const button of [copy, txt]) button.classList.remove("done");
};
copy.onclick = async () => {
  notice.classList.remove("error");
  const value = text.value;
  try {
    await copyResult(value);
    if (value === text.value) flashDone(copy, notice);
  } catch {
    text.select();
    notice.classList.add("error");
    notice.textContent = "Use your device’s Copy command.";
  }
};
txt.onclick = () => {
  if (save(new Blob([text.value + "\n"], {type:"text/plain"}), "example.txt")) flashDone(txt, notice);
};
for (const label of ["Primary", "Secondary", "Disabled"]) {
  const key = actionKey(label, {primary:label === "Primary"});
  key.disabled = label === "Disabled";
  key.onclick = () => id("keyState").textContent = label + " pressed";
  id("custom").append(key);
}
