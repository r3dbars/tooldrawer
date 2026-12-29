import assert from "node:assert/strict";
import test from "node:test";
import { DRAWERS } from "../src/tools/drawers.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { setupStudio, stubNeed, until } from "./studio-page.mjs";

for (const id of ["identify-speakers", "remove-music"]) {
  const speakers = id === "identify-speakers";
  for (const failures of [["network", "HTTP", "404", "decode"], ["silent", "truncated"]]) {
    test(id + " offers Retry after " + failures.join(", ") + " failures and processes only the recovered sample", async t => {
      const files = [];
      stubNeed(t, id, async (ctx, [file]) => {
        files.push(file);
        ctx.show(document.createElement("p"));
      });
      const { drawer, face, body, notice, retry } = setupStudio(t, DRAWERS.find(tool => tool.id === id));
      t.after(() => drawer.dispose());

      const events = [];
      t.after(onDiagnostic(row => events.push(row)));

      // Fail just the second voice of the conversation. The first alone isn't a demo.
      let attempts = 0;
      const modes = [];
      t.mock.method(globalThis, "fetch", async (url, { cache = "default" }) => {
        if (url === "/api/events") return new Response(null, { status: 202 });
        const second = url.endsWith("/am_michael-draft.mp3");
        if (second === speakers) modes.push(cache);
        const failure = second === speakers ? failures[attempts++] : undefined;
        if (failure) {
          if (failure === "network") throw new TypeError("Failed to fetch");
          if (failure === "HTTP") return new Response(null, { status: 503 });
          if (failure === "404") return new Response(null, { status: 404 });
          if (failure === "decode") return new Response(new Uint8Array());
          return new Response(Uint8Array.of(failure === "silent" ? 0 : 3));
        }
        return new Response(Uint8Array.of(second ? 2 : 1));
      });
      const previous = globalThis.OfflineAudioContext;
      t.after(() => {
        if (previous === undefined) delete globalThis.OfflineAudioContext;
        else globalThis.OfflineAudioContext = previous;
      });
      globalThis.OfflineAudioContext = class {
        constructor(channels, frames, rate) { this.rate = rate; }
        async decodeAudioData(bytes) {
          if (!bytes.byteLength) throw new DOMException("Invalid sample", "EncodingError");
          const marker = new Uint8Array(bytes)[0];
          const duration = marker === 3 ? 4 : 15;
          const pcm = new Float32Array(this.rate * duration).fill([0, 0.5, -0.5, 0.5][marker]);
          return { sampleRate: this.rate, numberOfChannels: 1, duration, length: pcm.length, getChannelData: () => pcm };
        }
      };

      face.querySelector(".example").click();
      for (const failure of failures) {
        await until(() => !body.inert);
        assert.equal(files.length, 0, failure);
        assert.match(notice.textContent, /(?:Sample unavailable|Could not open the example).*Retry/i);
        assert.equal(retry.hidden, false);
        retry.click();
      }
      await until(() => !body.inert);
      assert.equal(attempts, failures.length + 1);
      assert.equal(modes[0], "default");
      assert.deepEqual(modes.slice(-2), ["reload", "reload"], "Retry bypasses a cached broken example");
      assert.ok(events.some(row => row.event === "error"));
      assert.equal(files.length, 1);
      assert.equal(retry.hidden, true);
      assert.equal(notice.textContent, "");
      const starts = events.filter(row => row.event === "run_started");
      assert.equal(starts.length, attempts);
      for (let i = 1; i < starts.length; i++) assert.equal(starts[i].fields.retry_of, starts[i - 1].fields.run);
      const wav = new DataView(await files[0].arrayBuffer());
      const rate = wav.getUint32(24, true);
      const channels = wav.getUint16(22, true);
      const at = sec => wav.getInt16(44 + Math.round(rate * sec) * channels * 2, true);
      if (speakers) {
        assert.deepEqual([1, 3, 7, 10].map(sec => Math.sign(at(sec))), [1, -1, 1, -1]);
      } else {
        // At the bar boundary the backing track is quiet, leaving the normalized voice.
        assert.ok(Math.abs(at(6) / 32768 - 0.62) < 0.01);
      }
    });
  }
}

test("Clean Up Audio fetches a fresh sample after a failed decode, but asks for a new file after a failed upload", async t => {
  const attempts = [];
  let requests = 0, picks = 0;
  const modes = [];
  t.mock.method(globalThis, "fetch", async (url, { cache = "default" }) => {
    if (url === "/api/events") return new Response(null, { status: 202 });
    modes.push(cache);
    return new Response(["broken", "", "good", "good", "good"][requests++]);
  });
  stubNeed(t, "clean-audio", async (ctx, [file]) => {
    const input = await file.text();
    assert.equal(ctx.isSample, input !== "bad upload");
    attempts.push(input);
    if (input !== "good") throw new DOMException("Can't decode", "EncodingError");
    if (requests === 4) throw Object.assign(new Error(), { stage: "model_fetch", code: "offline" });
    ctx.show(document.createElement("p"));
  });
  const { drawer, face, body, studio, notice, retry } = setupStudio(t, DRAWERS.find(tool => tool.id === "clean-audio"));
  t.after(() => drawer.dispose());
  studio.querySelector("input").click = () => { picks++; };

  drawer.acceptFiles([new File(["bad upload"], "clip.wav")]);
  await until(() => !body.inert);
  assert.match(notice.textContent, /No readable audio in .*Try WAV/);
  retry.click();
  assert.equal(picks, 1);
  assert.deepEqual(attempts, ["bad upload"]);

  face.querySelector(".example").click();
  for (const failure of ["broken", "empty"]) {
    await until(() => !body.inert);
    assert.equal(retry.hidden, false, failure);
    assert.match(notice.textContent, /Sample unavailable.*Retry/, failure);
    retry.click();
  }
  await until(() => !body.inert);
  assert.equal(picks, 1);
  assert.equal(requests, 3);
  assert.deepEqual(modes, ["default", "reload", "reload"]);
  assert.deepEqual(attempts, ["bad upload", "broken", "good"]);
  assert.equal(notice.textContent, "");
  assert.equal(retry.hidden, true);
  // A new attempt with a working cached sample and a model failure should
  // not need another network transfer for the sample.
  drawer.dispose();
  face.querySelector(".example").click();
  await until(() => !body.inert);
  assert.equal(retry.hidden, false);
  retry.click();
  await until(() => !body.inert);
  assert.deepEqual(modes.slice(3), ["default", "default"]);
  assert.equal(retry.hidden, true);
});
