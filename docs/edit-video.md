# Cut words out of a video

You have a recorded interview. You want it without the ums, the long silences and the answer that went nowhere. [Remove Fillers & Pauses](https://tooldrawer.app/edit-video) turns the speech into a transcript. Delete words there and the picture and sound go with them. You check the cuts by playing them and leave with a new video file.

If you only want the ums and long pauses gone, **Clean up video** does that in one press. A local agent can [do the same to a file](#clean-up-a-file-from-an-agent-or-terminal).

Use Chrome on a computer. Choose an English MP4, MOV or WebM up to 30 minutes long. If a copy or download stopped early, it usually says the end of the video is missing instead of saving a shorter one. Copy or download the file again. The first use downloads about 580 MB of model files. The models run on the processor, so a long video takes a while. Keep the tab open.

## Edit a video

1. Choose a video or try the sample. Wait for the transcript.
2. Press **Clean up video** to cut the ums and uhs it found and trim the long gaps, leaving a short breath. To do only one, use **Remove fillers** or **Shorten pauses**. **Undo** reverses any of these in a single step.
3. To cut anything else, select the words and press **Delete**. Click a crossed-out word to put it back.
4. Play the edit. Listen across each cut for a clipped word and watch for a jump in the picture.
5. Press **Save video**. You get a new MP4, or a WebM if the browser can't make an MP4. The original file does not change.

The sample says “Quick update before Friday. The launch is still on track, um, but I need two more days for testing. Um, can we move the review to Tuesday?” It has a two-second pause before the second “um”.

## What it leaves for you

- The transcript can miss or mishear a word. Check names and numbers against the sound.
- It leaves the start and end alone. **Clean up video** and **Shorten pauses** only cut between words. Anything before the first word or after the last stays, even if it is quiet, because it may be an intro, music or a shot you want. To shorten it, trim the video in another app.
- Some ums stay in. The tool leaves a sound alone if cutting it could damage a word, or if two people talk at once.
- It checks pauses for laughter. Shorten pauses skips gaps marked **review** when it detects a picture change or cannot check the picture. Delete it yourself if you don't need it.
- Saving encodes the picture and sound again. Compare fine detail with the original.
- It only removes parts. It does not add captions, music or new footage. For subtitles, save the video first and [make an SRT file](https://tooldrawer.app/local-subtitles) from it, so the times match the edit.
- It keeps the picture's shape. For a 9:16 copy, save the edit first and open that file in [Reframe Video](reframe-video.md).

## Clean up a file from an agent or terminal

`edit-video` makes the same two cuts as **Clean up video** and saves an MP4. A local agent calls it as `edit_video` and can pass the result to `transcribe` for a separate SRT file. It never draws captions on the picture. From 0.12.0 it can also cut chosen words: `--analyze-only` prints the transcript with a number on every word, and `--cut 12-16` removes those. [See how](agent-cli.md#cut-words-you-choose). Use the browser when you want to click the words and hear the cuts first.

It needs tooldrawer 0.8.0 or later from npm. [Run it](agent-cli.md#remove-fillers-and-pauses-locally) on a Mac or Windows computer with Google Chrome and H.264 and AAC encoding. The editor re-encodes the MP4, so large or HDR videos can change size or color range.

The hosted `edit_video` call in Claude and ChatGPT is different. It opens the editor described above, and the person chooses the video there.

## What stays on your device

The browser reads the video, runs the models and writes the new file. The video, sound and transcript are not uploaded. The browser may keep a temporary copy of an export in private storage while it downloads. If you close the tab, the editor checks for leftover copies the next time you open it. The local command also keeps the video on your computer. An agent that calls it sees the file paths and the numbers in the result. Model and code downloads need a connection. Hugging Face and PyPI can see those requests, as with any download, but not your video. [Telemetry rules](telemetry.md#rules) cover what usage reports can contain.

## How it finds a cut

1. [Mediabunny](https://mediabunny.dev/) and WebCodecs decode the sound to 16 kHz mono.
2. Cohere Transcribe produces a timed transcript in verbatim mode so it can include ums.
3. Clarity finds the edges of each um. Silero, MarbleNet and FireRedVAD check that a pause has no speech in it.
4. CED-Tiny looks for laughter. pyannote looks for overlapping voices. Either one can hold back a cut.
5. The browser compares small frames around longer pauses to find picture changes.
6. WebCodecs encodes the parts you kept into a new file.

All the models use WebAssembly on the CPU. The rules are in [precise-cuts.js](../src/tools/edit-video/precise-cuts.js).

## Model files

The browser downloads these from Hugging Face and PyPI, checks each one against its pinned hash and keeps it in browser storage. None of them are on ToolDrawer’s model mirror. The pins are in [origins.json](../src/tools/edit-video/origins.json) and [clarity-origin.json](../src/tools/edit-video/clarity-origin.json).

| File | Pinned source | Size | License |
| --- | --- | --- | --- |
| Cohere Transcribe 2 Nano, Q4 | [onnx-community, `772ddbc`](https://huggingface.co/onnx-community/cohere-transcribe-2.0-nano-ONNX/tree/772ddbc4c50b683b944afd58dc48e1bbc9040797) | 547.3 MB | Apache-2.0 |
| Clarity Filler Detector 3.1.0 weights | [ark-tech, `6feebc3`](https://huggingface.co/ark-tech/filler-detector-coreml/tree/6feebc3c0bc98d47f33f493cc71916dc909b4048) | 13.6 MB | [MIT](../public/licenses/clarity.txt) |
| CED-Tiny | [mispeech, `ace276d`](https://huggingface.co/mispeech/ced-tiny/tree/ace276d29dd0bb3f3517b0fa8cf300738c409019) | 6.7 MB | Apache-2.0 |
| pyannote segmentation 3.0 | [onnx-community, `733a93b`](https://huggingface.co/onnx-community/pyannote-segmentation-3.0/tree/733a93b6473d019a773298e08cefa686894b1854) | 6.0 MB | MIT |
| FireRedVAD | [istupakov, `a9f00d6`](https://huggingface.co/istupakov/firered-vad-onnx/tree/a9f00d663d884726668a9425b1309957c8860b9f) | 2.4 MB | Apache-2.0 |
| Silero VAD 6.3 | [istupakov, `4eb4457`](https://huggingface.co/istupakov/silero-vad-onnx/tree/4eb445749f1adca3812a6a971e870c7d344d733d) | 2.2 MB | MIT |
| MarbleNet VAD 2.0 | [istupakov, `7ab92aa`](https://huggingface.co/istupakov/marblenet-vad-onnx/tree/7ab92aa50dedf18e15ffd7d713a46c31358d020c) | 0.5 MB | [NVIDIA Open Model License](../public/licenses/nvidia-open-model-license.txt) |
| FireRed and NeMo sound preparation, two files inside the Python package | [onnx-asr 0.13.0](https://pypi.org/project/onnx-asr/0.13.0/) | 0.3 MB | MIT |

ToolDrawer serves the libraries itself, in addition to the 580 MB:

- [Transformers.js at `6ba6832`](https://github.com/huggingface/transformers.js/tree/6ba6832863ce831e0b0fd357ff93e8f92232efc8), Apache-2.0. This commit is from [pull request 1995](https://github.com/huggingface/transformers.js/pull/1995), which was still open on December 22, 2026. No published release was used. Move to one when it supports this model.
- [ONNX Runtime Web 1.31.1](https://github.com/microsoft/onnxruntime/tree/v1.31.1), MIT, with [third-party notices](../public/licenses/onnxruntime-web-third-party.txt). Its WebAssembly file is 14.8 MB before compression.
- [Mediabunny 1.66.8](https://www.npmjs.com/package/mediabunny/v/1.66.8), MPL-2.0. If you change its files, publish the changed source under the same license.

[All notices for this tool](../public/licenses/edit-video.txt)

## License conditions to keep

- **MarbleNet:** Anyone who gives out a copy must include the full NVIDIA agreement and its attribution line. Use must follow NVIDIA's [Trustworthy AI terms](https://www.nvidia.com/en-us/agreements/trustworthy-ai/terms/). NVIDIA can update the agreement. The license ends for someone who sues claiming the model infringes copyright or a patent.
- **CED-Tiny:** The publisher's sources differ. The [model repository](https://huggingface.co/mispeech/ced-tiny) used here says Apache-2.0. The [training code](https://github.com/RicherMans/CED) is GPL-3.0, and the [checkpoints on Zenodo](https://zenodo.org/records/8275347) are CC BY 4.0. Use only the pinned `model.onnx` and don't copy the training code.
- **pyannote:** The [original repository](https://huggingface.co/pyannote/segmentation-3.0) is MIT but asks people to sign in and share contact details. The pinned ONNX copy is open and also marked MIT.

## Before you call it working

Follow the [sample check](sample-checks.md) in desktop Chrome, then try a longer recording of your own. Record the browser, computer and video length. Phones, Safari and Firefox need their own checks.

Check the local command separately. Run it on the same video, open the MP4 and listen across each cut. Then transcribe that MP4 and compare a few subtitle times near the end with the sound.
