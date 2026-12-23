# Five local models you can try with your own files

Start in a new folder with Node 24 and npm. Each example uses the published ToolDrawer CLI on CPU. The first call may download model files. For the corresponding browser engines, see the [browser benchmark](../../docs/model-benchmarks.md). Command timings and browser timings measure different runtimes.

## Kokoro and Moonshine

```sh
npx -y tooldrawer@latest speak "The lighthouse opens at noon." -o intro.wav
npx -y tooldrawer@latest transcribe intro.wav --format text -o intro.txt
```

Play the WAV before reading the TXT. If “noon” disappears, the audio tells you whether the recognizer or the voice needs investigation. Compare the source exports for [Kokoro](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) and [Moonshine](https://huggingface.co/onnx-community/moonshine-tiny-ONNX). Repeat with a rare name and a decimal number.

## RNNoise

```sh
npx -y tooldrawer@latest clean-audio noisy.wav -o clean.wav
```

Use a short clip of speech over steady noise. Compare quiet consonants at the same playback volume. Leave pauses intact for video. The [browser audio pipeline](../../src/tools/sound.js) runs a pinned WebAssembly build of [RNNoise](https://github.com/xiph/rnnoise). Check the input and output durations and listen to the final syllable.

## OR-MBG and super resolution

```sh
npx -y tooldrawer@latest cutout product.png --bg transparent -o subject.png
npx -y tooldrawer@latest upscale subject.png -o large.png
```

Use a 512 × 512 mug. Check the handle opening and verify that large.png is 1536 × 1536. The [OR-MBG export](https://huggingface.co/onnx-community/ormbg-ONNX) estimates a foreground mask. Enlargement can amplify any edge left by the mask. Check each intermediate result against a dark background.

## Integrate with Transformers.js and ONNX Runtime

To trace a model from browser input to inference, start with [the engine runtime](../../src/tools/engine-runtime.js) and [inference labels](../../src/tools/inference.js). For a new export, inspect the [model index](../../public/local-models.json), open the pinned repository revision, and verify the pipeline task, tokenizer, processor and external weight files. A model's Transformers.js tag is a starting point for testing.

Use [Transformers.js pipelines](https://huggingface.co/docs/transformers.js/en/pipelines) for supported tasks. For a custom graph, check the tensor names, shapes and data types against the model card before calling [ONNX Runtime Web](https://onnxruntime.ai/docs/get-started/with-javascript/web.html). Test CPU first. Reuse the same fixture and compare the actual outputs before changing runtimes.

Run `npm run bench:models -- --run voice transcribe cleanup cutout upscale` from the installed project on a free QA port. Then run `node scripts/bench/scorecard.mjs` with the same QA_PORT. Keep model files and benchmark captures out of Git.

## Refresh the directory

Run `python3 scripts/discovery/model-index.py` from the repository root with Python 3.9 or newer. The index samples ONNX community repositories by download count and records one small graph above 100,000 bytes per eligible repository. Some models split weights across files. The graph size excludes those other files and says nothing about total memory. Check the model card and license for your particular use. Only the three named browser results link to measured performance. A missing entry or tag tells you nothing about compatibility.
