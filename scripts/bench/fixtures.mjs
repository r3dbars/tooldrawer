import { noisy, NOISE_SEED } from "./metrics.mjs";
import { toolFixtures } from "./tool-fixtures.mjs";

const story = "A red kite flew across the sky. I could hear the ocean.";
const prompts = [
  "The green train leaves the station at noon.",
  "Please bring twelve paper cups and three blue plates.",
  "Can you hear the rain outside the library?",
];

function canvas(w, h) {
  const el = document.createElement("canvas");
  el.width = w;
  el.height = h;
  return el.getContext("2d", { willReadFrequently: true });
}

function scan(scale) {
  const lines = ["River Market", "Invoice 1042", "Pens  12  $3.50", "Paper  24  $8.25", "Total  $11.75", "riley@example.com"];
  const c = canvas(480 * scale, 270 * scale);
  c.scale(scale, scale);
  c.fillStyle = "white";
  c.fillRect(0, 0, 480, 270);
  c.fillStyle = "#202020";
  c.font = "26px monospace";
  lines.forEach((line, i) => c.fillText(line, 24, 38 + 40 * i));
  return { name: "invoice-" + scale, input: c.canvas, reference: lines.join("\n") };
}

// Save the antialiased alpha before compositing. The handle opening is background.
function mug(pattern) {
  const c = canvas(512, 512);
  c.strokeStyle = "#b44518";
  c.lineWidth = 32;
  c.beginPath();
  c.arc(348, 244, 78, 0, Math.PI * 2);
  c.stroke();
  const paint = c.createLinearGradient(95, 0, 355, 0);
  paint.addColorStop(0, "#a13912");
  paint.addColorStop(0.35, "#ff983f");
  paint.addColorStop(1, "#c3471a");
  c.fillStyle = paint;
  c.beginPath();
  c.roundRect(95, 115, 260, 290, [12, 12, 65, 65]);
  c.fill();
  c.fillStyle = "#583420";
  c.beginPath();
  c.ellipse(225, 120, 127, 18, 0, 0, Math.PI * 2);
  c.fill();
  const reference = c.getImageData(0, 0, 512, 512).data.filter((_, i) => i % 4 === 3);
  const bg = canvas(512, 512);
  bg.fillStyle = "#dfeef5";
  bg.fillRect(0, 0, 512, 512);
  if (pattern) {
    bg.fillStyle = "#89adba";
    for (let y = 0; y < 512; y += 64) bg.fillRect(0, y, 512, 28);
  }
  bg.drawImage(c.canvas, 0, 0);
  return { name: pattern ? "striped" : "plain", input: bg.canvas.toDataURL(), reference };
}

// guard: build the task's guard set (scripts/bench/guards.mjs) instead of its tuning cases.
export async function fixtures(task, { guard = false } = {}) {
  // First, so a run does not load the other tools' fixtures.
  if (task === "add-captions") {
    const { cases, words } = await (await fetch("/references/add-captions.json")).json();
    const reference = { events: words.map(([text, start, end]) => ({ text, start, end })) };
    const context = new OfflineAudioContext(1, 1, 16000);
    const pcm = (await context.decodeAudioData(await (await fetch("/podcast.mp3")).arrayBuffer())).getChannelData(0);
    return cases.map(({ name, db, seed }) => ({ name, seed, input: noisy(pcm, db, seed), reference }));
  }
  if (task === "edit-video") return (await import("./tasks/edit-video.mjs")).editVideoCases();
  if (task === "reframe-video") return (await import("./tasks/reframe-video.mjs")).reframeVideoCases();
  const tool = await toolFixtures(task, { guard });
  if (tool) return tool;
  // The first fixed cases stay, so their scores continue; seeded tiers follow (tasks/legacy.mjs).
  if (task === "voice") return (await import("./tasks/legacy.mjs")).voiceCases(prompts);
  if (task === "ocr") return (await import("./tasks/legacy.mjs")).ocrCases([scan(1), scan(0.5)]);
  if (task === "cutout") return [mug(false), mug(true)];
  const rate = task === "transcribe" ? 16000 : 48000;
  const context = new OfflineAudioContext(1, 1, rate);
  const data = await (await fetch("/story.mp4")).arrayBuffer();
  const clean = (await context.decodeAudioData(data)).getChannelData(0);
  const dbs = task === "transcribe" ? [null, 10, 0] : [10, 0];
  return dbs.map(db => ({
    name: db === null ? "clean" : db + "dB",
    ...(db !== null && { seed: NOISE_SEED }),
    input: db === null ? clean : noisy(clean, db),
    reference: task === "transcribe" ? story : clean,
  }));
}
