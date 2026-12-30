// A talk with slides: a few new pictures for each slide, then nothing new until the next one. Safari's
// engine keeps an old slide on screen after some jumps, above all after the last new picture of a video.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";
import { STUB_WORKER, clipEnds, near, openColours, pictureColour } from "./helpers/moments.mjs";

// When each slide starts, its colour, and the pitch heard during it.
const SLIDES = [[0, "#d02020", 300], [6.5, "#2040d0", 420], [319 / 30, "#20a040", 560], [586 / 30, "#e0c020", 740], [742 / 30, "#e0e0e0", 980]], END = 31;
const colours = SLIDES.map(([, hex]) => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255));
// Knows each slide by its colour, and finds it by its number.
const SLIDE_WORKER = STUB_WORKER.replace("const idx = frameCursor++;", `const seen = [0, 1, 2].map(c => event.data.frames[(i * 3 + c) * 224 * 224 + 60 * 224 + 112] * [0.26862954, 0.26130258, 0.27577711][c] + [0.48145466, 0.4578275, 0.40821073][c]);
      const far = ${JSON.stringify(colours)}.map(rgb => Math.hypot(...rgb.map((v, c) => v - seen[c]))), idx = far.indexOf(Math.min(...far));`)
  .replace("(idx % 4)", "idx").replace("embeddings[1] = 1;", "embeddings[Number(/\\d/.exec(event.data.queries[0])[0]) - 1] = 1;");

/** The last slide gets six pictures like the others, or `moving` ones up to the end of the sound. */
async function talk(file, moving) {
  const ends = [...SLIDES.slice(1).map(([from]) => from), END], n = SLIDES.map(([from]) => Math.round(from * 30));
  const parts = SLIDES.map(([from, hex], i) => `color=c=${hex.replace("#", "0x")}:s=640x360:r=30,trim=end_frame=${Math.round((ends[i] - from) * 30)}[s${i}]`).join(";");
  const keep = n.map((at, i) => `between(n,${at},${moving && i === 4 ? 1e4 : at + 5})`).join("+");
  const pitch = SLIDES.map(([from, , hz], i) => `sin(2*PI*${hz}*t)*between(t,${from},${ends[i] - 1e-6})`).join("+");
  execFileSync("ffmpeg", ["-v", "error", "-filter_complex", `${parts};${n.map((_, i) => `[s${i}]`).join("")}concat=n=5[talk];color=c=white:s=40x30:r=30[bar];[talk][bar]overlay=x='mod(round(t*30)*6\\,560)':y=280:shortest=1,select='${keep}'[v]`,
    "-f", "lavfi", "-i", `aevalsrc='0.3*(${pitch})':s=48000:d=${END}`, "-map", "[v]", "-map", "0:a", "-fps_mode", "vfr", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-g", "30", "-c:a", "aac", file]);
  return readFile(file);
}

/** Which slide's pitch is heard at each time of a clip, 1 to 5. */
const heard = (page, bytes, times) => page.evaluate(async ([data, times, pitches]) => {
  const sound = await new OfflineAudioContext(1, 1, 48000).decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer), wave = sound.getChannelData(0);
  return times.map(time => {
    const part = wave.subarray(Math.round(time * 48000), Math.round(time * 48000) + 4800), loud = pitches.map(hz => {
      let a = 0, b = 0;
      part.forEach((v, i) => { a += v * Math.cos(2 * Math.PI * hz * i / 48000); b += v * Math.sin(2 * Math.PI * hz * i / 48000); });
      return Math.hypot(a, b);
    });
    return loud.indexOf(Math.max(...loud)) + 1;
  });
}, [bytes.toString("base64"), times, SLIDES.map(([, , hz]) => hz)]);

/** Where the white bar is in a saved picture, in pixels. It moves 6 with every picture of the video. */
const bar = (page, png) => page.evaluate(async data => {
  const picture = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob()), g = new OffscreenCanvas(picture.width, picture.height).getContext("2d");
  g.drawImage(picture, 0, 0);
  const row = g.getImageData(0, 295, picture.width, 1).data;
  return Array.from({ length: picture.width }, (_, x) => Math.min(...row.slice(x * 4, x * 4 + 3))).findIndex(v => v > 242);
}, png.toString("base64"));

const clock = seconds => { const tenths = Math.floor(seconds * 10 + 1e-6); return "0:" + String(Math.floor(tenths / 10)).padStart(2, "0") + (tenths % 10 ? "." + tenths % 10 : ""); };

for (const [name, moving] of [["sound goes on after the last picture", false], ["picture and sound end together", true]]) {
  test(`every slide up to the last is found, shown and saved with its own sound (${name})`, { tag: ["@find-moments", "@site"] }, async ({ page }, info) => {
    test.setTimeout(120_000);
    const { panel, button } = await openColours(page, await talk(info.outputPath("talk.mp4"), moving), SLIDE_WORKER);
    const video = panel.locator(".fm-video"), time = panel.locator(".fm-time"), box = panel.locator(".fm-video-box"), shows = async () => pictureColour(page, await box.screenshot()).then(rgb => SLIDES.findIndex(([, hex]) => near(rgb, hex)) + 1);
    const frame = async () => pictureColour(page, await download(page, button("Save frame"), /\.png$/)).then(rgb => SLIDES.findIndex(([, hex]) => near(rgb, hex)) + 1);
    // The last slide and the one just before it, each after a jump from the other end of the talk.
    for (const slide of [5, 4, 1, 5, 2, 4]) {
      const from = SLIDES[slide - 1][0], to = SLIDES[slide]?.[0] ?? END;
      await button("Exact clip, only the scene").click();
      await panel.locator(".fm-query").fill("slide " + slide);
      await button("Find").click();
      await expect(time, "card of slide " + slide).toHaveText([`${clock(from)} – ${clock(to)}`]);
      await expect.poll(shows, "on screen, slide " + slide).toBe(slide);
      expect(await frame(), "saved frame of slide " + slide).toBe(slide);
      const card = await panel.locator(".fm-card img").getAttribute("src");
      expect(near(await pictureColour(page, Buffer.from(card.split(",")[1], "base64")), SLIDES[slide - 1][1]), "card picture").toBe(true);
      if (slide < 4) continue;
      for (const pad of [0, 2]) {
        await button(pad ? "Clip window plus or minus 2 seconds" : "Exact clip, only the scene").click();
        // The scan looks at 0.5 s, 1.5 s and so on. A wider window counts from the first and last look at the slide.
        const start = pad ? Math.ceil(from - 0.5) + 0.5 - pad : from, end = pad ? Math.min(END, Math.ceil(to - 0.5) - 0.5 + pad) : to, length = end - start;
        await expect(time).toHaveText([`${clock(start)} – ${clock(end)}`]);
        const bytes = await download(page, button("Save clip"), /-moment-1-0m\d\ds\.mp4$/), clip = await clipEnds(page, bytes);
        const first = pad ? slide - 1 : slide, last = slide === 4 && pad ? 5 : slide;
        expect(near(clip.first, SLIDES[first - 1][1]) && near(clip.last, SLIDES[last - 1][1]), `slide ${slide} ±${pad} ` + JSON.stringify(clip)).toBe(true);
        expect(Math.abs(clip.picture - length) + Math.abs(clip.sound - length), `slide ${slide} ±${pad} ` + JSON.stringify(clip)).toBeLessThan(0.1);
        const times = [0.1, from - start + 0.1, length / 2, to - start - 0.25, length - 0.25];
        expect(await heard(page, bytes, times), `sound of slide ${slide} ±${pad}`).toEqual([first, slide, slide, slide, last]);
      }
    }
    // By hand, from the first slide to places long after the last new picture, and back.
    const line = panel.getByRole("slider", { name: "Seek video", exact: true });
    for (const [at, slide] of [[30, 5], [3, 1], [12, 3], [23, 4], [15, 3], [27, 5], [9, 2], [18, 3], [30.5, 5], [18, 3]]) {
      await line.fill(String(Math.round(at / END * 1000)));
      await expect.poll(shows, `line at ${at}`).toBe(slide);
      // The very picture of the file that is up at that time, not only one of the same slide.
      const first = Math.round(SLIDES[slide - 1][0] * 30), source = moving && slide === 5 ? Math.floor(await video.evaluate(v => v.currentTime) * 30 + 0.01) : first + 5;
      const png = await download(page, button("Save frame"), /\.png$/);
      expect(near(await pictureColour(page, png), SLIDES[slide - 1][1]), `frame at ${at}`).toBe(true);
      expect(Math.abs(await bar(page, png) - source * 6 % 560), `frame at ${at} is picture ${source}`).toBeLessThan(3);
      expect(Math.abs(await video.evaluate(v => v.currentTime) - at), "the line stays where it was put").toBeLessThan(0.05);
    }
    // Playing on from there shows slide 3 until slide 4 is due.
    const seen = page.evaluate(() => new Promise(done => {
      const video = document.querySelector(".fm-video"), g = new OffscreenCanvas(16, 9).getContext("2d", { willReadFrequently: true }), log = [];
      (function look() {
        g.drawImage(document.querySelector(".fm-cover") ?? video, 0, 0, 16, 9);
        log.push([video.currentTime, ...g.getImageData(8, 3, 1, 1).data.slice(0, 3)]);
        video.currentTime > 20.5 ? done(log) : requestAnimationFrame(look);
      })();
    }));
    await button("Play").click();
    const wrong = (await seen).filter(([at, ...rgb]) => at < 19.4 ? !near(rgb, SLIDES[2][1]) : at > 19.9 && !near(rgb, SLIDES[3][1]));
    expect(wrong).toEqual([]);
    await expect(panel.locator(".fm-cover")).toHaveCount(0);
  });
}
