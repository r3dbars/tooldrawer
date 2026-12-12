// Runs in a disposable worker. Only public runtime and pinned model URLs leave the device.
export function workflowModels() {
  self.onmessage = async ({ data: { type, input } }) => {
    try {
      const cdn = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";
      const { env, pipeline, AutoProcessor, AutoModelForAudioFrameClassification } = await import(cdn);
      env.allowLocalModels = false;
      env.backends.onnx.wasm.numThreads = 1;
      const tell = (status, fraction) => self.postMessage({ status, fraction });
      const opts = {
        device: "wasm",
        dtype: "q8",
        progress_callback: (p) => {
          if (p.status === "progress") tell("Loading local model…", p.progress / 100);
        },
      };
      let result = [];
      if (type === "handwriting") {
        const read = await pipeline("image-to-text", "Xenova/trocr-small-handwritten", {
          ...opts,
          revision: "02bea33ca09a70e2e2d91140a7e6e1a729606a5b",
        });
        tell("Reading line…");
        result = (await read(input, { max_new_tokens: 96 }))[0].generated_text;
      } else if (type === "translate-subtitles") {
        const translate = await pipeline("translation", "Xenova/opus-mt-es-en", {
          ...opts,
          revision: "eadfd7c658a9d8929ac3b8e996b68a68e2c7d480",
        });
        for (const text of input) {
          tell("Translating cue " + (result.length + 1) + " of " + input.length, result.length / input.length);
          result.push((await translate(text, { max_new_tokens: 160 }))[0].translation_text);
        }
      } else {
        const id = "onnx-community/pyannote-segmentation-3.0";
        const config = { ...opts, revision: "733a93b6473d019a773298e08cefa686894b1854" };
        const model = await AutoModelForAudioFrameClassification.from_pretrained(id, config);
        const process = await AutoProcessor.from_pretrained(id, config);
        // Local speaker indices are permutation invariant. Align adjacent windows
        // by votes in the shared two seconds, leaving uncertain turns editable.
        for (let i = 0; i < input.length; i += 128000) {
          tell("Separating voices…", i / input.length);
          const pcm = input.subarray(i, i + 160000);
          const frame = new Float32Array(160000);
          frame.set(pcm);
          const { logits } = await model(await process(frame));
          const [turns] = process.post_process_speaker_diarization(logits, frame.length);
          const offset = i / 16000;
          const local = turns.map((t) => ({ ...t, start: t.start + offset, end: t.end + offset }));
          let vote = 0;
          for (const a of local)
            for (const b of result) {
              const overlap = Math.min(a.end, b.end) - Math.max(a.start, b.start);
              if (overlap > 0) vote += overlap * (a.id === b.id ? 1 : -1);
            }
          for (const t of local) {
            if (t.end <= offset + (i ? 2 : 0)) continue;
            if (vote < 0 && t.id < 2) t.id = 1 - t.id;
            result.push(t);
          }
          if (pcm.length >= input.length - i) break;
        }
      }
      self.postMessage({ result });
    } catch (e) {
      self.postMessage({ error: e.message || "Could not load this model." });
    }
  };
}
