// Known artwork, display rotations and subtitle encodings for run.mjs.
// All fixture files live in the run's fresh directory.
import { writeFileSync } from "node:fs";
import { ffmpeg } from "./consume.mjs";

export async function sheet(sharp, path) {
  const pixels = Buffer.alloc(32 * 24 * 4, 255);
  for (let y = 4; y < 20; y++) for (let x = 4; x < 28; x++) {
    const hole = x >= 8 && x < 13 && y >= 9 && y < 16;
    const color = x >= 16 ? [232, 112, 32, 96] : [32, 96, 208, hole ? 0 : 255];
    pixels.set(color, (y * 32 + x) * 4);
  }
  await sharp(pixels, { raw: { width: 32, height: 24, channels: 4 } }).png().toFile(path);
}

// The first and last sentences sit in separate 3.5 s windows. The recording,
// the cleaned WAV, the recognition stream and the AAC use different clocks.
export function recording(one, two, path, rate) {
  ffmpeg("-i", one, "-i", two, "-filter_complex",
    "[0:a]adelay=1000:all=1[a];[1:a]adelay=3750:all=1[b];[a][b]amix=inputs=2:normalize=0,apad",
    "-t", "7", "-ar", String(rate), "-ac", "2", path);
}

export function movie(file, wav, rotation) {
  // Store the inverse turn, then set a display matrix by stream-copying.
  // The decoded upright picture must be identical in layout in every case.
  const turn = { 0: "null", 90: "transpose=clock", "-90": "transpose=cclock", 180: "hflip,vflip" }[rotation];
  const raw = file("stored-" + rotation + ".mp4");
  const path = file("source-" + rotation + ".mp4");
  const boxes = [
    "drawbox=x=0:y=0:w=22:h=22:color=0x303030:t=fill",
    "drawbox=x=158:y=0:w=22:h=22:color=0x707070:t=fill",
    "drawbox=x=0:y=298:w=22:h=22:color=0xb0b0b0:t=fill",
    "drawbox=x=158:y=298:w=22:h=22:color=0xf0f0f0:t=fill",
    "drawbox=x=80:y=0:w=20:h=20:color=white:t=fill:enable='gte(t,3.5)'",
  ];
  ffmpeg("-f", "lavfi", "-i", "color=black:s=180x320:r=24:d=7", "-i", wav,
    "-vf", [...boxes, turn].join(","), "-c:v", "libx264", "-c:a", "aac", "-ar", "44100", raw);
  ffmpeg("-display_rotation:v:0", String(rotation), "-i", raw, "-c", "copy", path);
  return path;
}

export const review = { start: 0.5, end: 1.75, text: "Café & tea 2 < 5 > 1." };

// A direct word schedule bypasses both subtitle readers. An identical
// mistake in the SRT and VTT paths should still change the rendered pixels.
export function wordSchedule(path) {
  const words = review.text.split(" ");
  const at = i => review.start + (review.end - review.start) * i / words.length;
  writeFileSync(path, JSON.stringify(words.map((text, i) => ({ text, start: at(i), end: at(i + 1) }))));
  return path;
}

export function sidecars(file) {
  const srt = "1\r\n00:00:00,500 --> 00:00:01,750\r\n" + review.text;
  const utf16 = Buffer.from("\uFEFF" + srt, "utf16le");
  const text = "Café &amp; tea 2 &lt; 5 &gt; 1.";
  const vtt = "\uFEFFWEBVTT\r\n\r\n1\r\n00:00:00.500 --> 00:00:01.750\r\n<v Host>" + text;
  return [
    ["plain.srt", Buffer.from(srt)],
    ["bom.srt", Buffer.from("\uFEFF" + srt)],
    ["little.srt", utf16],
    ["big.srt", Buffer.from(utf16).swap16()],
    ["escaped.vtt", Buffer.from(vtt)],
    ["short.vtt", Buffer.from("WEBVTT\n\n00:00.500 --> 00:01.750\n" + text + "\n")],
  ].map(([name, bytes]) => {
    writeFileSync(file(name), bytes);
    return file(name);
  });
}
