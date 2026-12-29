// Stand-ins and checks for Find Video Moments: a model that answers at once, made-up videos, and what is in a saved clip.
import { expect } from "@playwright/test";

export const STUB_WORKER = `
let frameCursor = 0;
self.onmessage = (event) => {
  const { id, type, count } = event.data || {};
  const dim = 512;
  if (type === "init") {
    frameCursor = 0;
    self.postMessage({ id, result: { ready: true, dim } });
    return;
  }
  if (type === "encodeFrames") {
    const n = count || 1;
    const embeddings = new Float32Array(n * dim);
    for (let i = 0; i < n; i++) {
      const idx = frameCursor++;
      embeddings[i * dim + (idx % 4)] = 1;
    }
    self.postMessage({ id, result: { embeddings, count: n, dim } }, [embeddings.buffer]);
    return;
  }
  if (type === "encodeText") {
    const embeddings = new Float32Array(dim);
    embeddings[1] = 1;
    self.postMessage({ id, result: { embeddings, count: 1, dim } }, [embeddings.buffer]);
    return;
  }
  if (type === "encodeImage") {
    const embedding = new Float32Array(dim);
    embedding[0] = 1;
    self.postMessage({ id, result: { embedding, dim } }, [embedding.buffer]);
  }
};
`;

// Four scenes of flat colour, each ending on a frame the scan never looks at.
export const SCENES = [[0, 2.2, "#c02020"], [2.2, 5.3, "#2030c0"], [5.3, 7.4, "#20a040"], [7.4, 9, "#e0c020"]];
async function serveMediabunny(page) {
  const { build } = await import("esbuild");
  const { outputFiles } = await build({ stdin: { contents: 'export * from "mediabunny"', resolveDir: "." }, bundle: true, write: false, format: "esm" });
  await page.route("**/qa-mediabunny.mjs", r => r.fulfill({ contentType: "text/javascript", body: outputFiles[0].text }));
}
async function colourScenes(page) {
  return Buffer.from(await page.evaluate(async scenes => {
    const m = await import("/qa-mediabunny.mjs"), fps = 30, rate = 48000, length = scenes.at(-1)[1];
    const canvas = new OffscreenCanvas(320, 180), g = canvas.getContext("2d");
    const output = new m.Output({ format: new m.Mp4OutputFormat(), target: new m.BufferTarget() });
    const video = new m.CanvasSource(canvas, { codec: "avc", bitrate: 1e6 }), audio = new m.AudioBufferSource({ codec: "aac", bitrate: 96000 });
    output.addVideoTrack(video, { frameRate: fps });
    output.addAudioTrack(audio);
    await output.start();
    const sound = new AudioBuffer({ length: length * rate, sampleRate: rate, numberOfChannels: 1 });
    sound.getChannelData(0).forEach((_, i, all) => { all[i] = 0.2 * Math.sin(i * 2 * Math.PI * 440 / rate); });
    await audio.add(sound);
    for (let i = 0; i < length * fps; i++) {
      const t = i / fps;
      g.fillStyle = scenes.find(([from, to]) => t >= from - 1e-6 && t < to - 1e-6)[2];
      g.fillRect(0, 0, 320, 180);
      await video.add(t, 1 / fps);
    }
    await output.finalize();
    return Array.from(new Uint8Array(output.target.buffer));
  }, SCENES));
}

/** The first and last picture of a clip as `#rrggbb`, and how long its picture and sound are. */
export const clipEnds = (page, bytes) => page.evaluate(async data => {
  const m = await import("/qa-mediabunny.mjs");
  const input = new m.Input({ source: new m.BufferSource(Uint8Array.from(atob(data), c => c.charCodeAt(0))), formats: m.ALL_FORMATS });
  const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack(), colours = [];
  for await (const { canvas } of new m.CanvasSink(video, { width: 1, height: 1, fit: "fill" }).canvases())
    colours.push([...canvas.getContext("2d").getImageData(0, 0, 1, 1).data].slice(0, 3));
  const stamps = [];
  for await (const { timestamp } of new m.EncodedPacketSink(video).packets()) stamps.push(timestamp);
  return { stamps, first: colours[0], last: colours.at(-1), picture: await video.computeDuration(), sound: await audio?.computeDuration() };
}, bytes.toString("base64"));
export const near = (rgb, hex) => rgb.every((v, i) => Math.abs(v - parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)) < 24);

/** The middle colour of the picture the player shows, or of a saved PNG. */
export const pictureColour = (page, png) => page.evaluate(async data => {
  const g = document.createElement("canvas").getContext("2d");
  const from = data ? await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob()) : document.querySelector(".fm-video");
  g.drawImage(from, 0, 0, 160, 90);
  return [...g.getImageData(80, 30, 1, 1).data].slice(0, 3);
}, png?.toString("base64"));

const COLOUR_WORKER = STUB_WORKER.replace("(idx % 4)", "[0, 0, 1, 1, 1, 2, 2, 3, 3][idx]");
// Knows a scene by its colour, wherever the scan finds it.
export const SEEING_WORKER = STUB_WORKER.replace("const idx = frameCursor++;", `const at = c => {
        const v = event.data.frames[(i * 3 + c) * 224 * 224 + 60 * 224 + 112];
        return v * [0.26862954, 0.26130258, 0.27577711][c] + [0.48145466, 0.4578275, 0.40821073][c];
      }, idx = at(2) > 0.5 ? 1 : at(1) < 0.4 ? 0 : at(0) > 0.5 ? 3 : 2;`);
export async function openColours(page, video, worker = COLOUR_WORKER) {
  // The scan sees 0.5, 1.5, 2.5 and so on. The stand-in model matches the pictures of the second scene.
  await page.context().route(/\/edit-video-runtime\/moments-worker\.js(?:\?|$)/, route =>
    route.fulfill({ contentType: "text/javascript", body: worker }));
  await page.goto("/find-moments");
  await serveMediabunny(page);
  const panel = page.locator('main[data-panel="find-moments"]'), buffer = video ?? await colourScenes(page);
  await panel.locator("input[type=file]").first().setInputFiles({ name: "Colours.mp4", mimeType: "video/mp4", buffer });
  await expect(panel.locator(".fm-card").first()).toBeVisible({ timeout: 30_000 });
  return { panel, buffer, button: name => panel.getByRole("button", { name, exact: true }) };
}
