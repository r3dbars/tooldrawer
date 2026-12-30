# Make a wide video vertical

You recorded an interview in landscape and want to post it on a phone-shaped screen. [Reframe Video](https://tooldrawer.app/reframe-video) crops it to 9:16 and moves the frame to whoever is speaking. Check each section on the timeline, change the framing where needed and save a vertical copy of the same length.

Use Chrome on a computer. Choose a wide MP4, MOV or WebM up to 30 minutes long. If the tool says the end of the video is missing, copy or download the file again. The first use downloads about 23 MB of model files. A long video takes a while, so keep the tab open.

If the video still has ums, pauses or mistakes in it, [cut those first in Remove Fillers & Pauses](edit-video.md). Save that copy, then make it vertical here.

## Reframe a video

1. Choose a video or try the sample. The sample is a drawn clip with a person on each side and two generated voices. Its scenes were found ahead of time, so it opens without the models.
2. Play the vertical preview. Select a section on the timeline to jump to it.
3. If the frame follows the wrong person, pick someone else under **Person**, or open **Framing** and select a face in the wide shot. Switch back to **Preview** to check the crop.
4. Choose a layout for the selected section.
   - **Follow speaker** keeps one person in the frame and moves to the next speaker. It says **Follow person** when there is no sound to go by, and **Follow subject** when nobody is in the video.
   - **Split screen** stacks two people. It needs two people in the picture.
   - **Whole picture** keeps the whole picture over a blurred copy of itself.
5. Use **Apply to all** to repeat that layout where it fits. **Undo** and **Redo** let you compare changes. **Reset** returns to the automatic framing.
6. Check the size beside the clock. Press **Save video**. You get an MP4, or a WebM if the browser can't make an MP4. The original file does not change.

## What to check

- The choice of speaker can be wrong. Watch the saved file once before you post it.
- A crop shows about a third of the original width, so a 4K original looks sharper than a 1080p one. A 1080p or larger video saves at 1080 × 1920. A 720p one saves at 720 × 1280.
- A scene with nobody to follow keeps the whole picture. Slides and screen recordings usually need that too, because a crop cuts off their edges.
- It changes the shape and nothing else. It does not pick highlights, add captions or add music.

## Reframe a file from an agent or terminal

`reframe-video` makes the vertical 9:16 MP4 (720x1280 or 1080x1920) and returns its `path`. Add `--full` (MCP: `full: true`) to get the detected `scenes` list too. A local agent calls it as `reframe_video`. Pass `--analyze-only` (MCP: `analyzeOnly: true`) to inspect scenes and speakers without encoding, then pass `--overrides` (MCP: `overrides`) to change single scenes or time ranges (layout, speaker, or horizontal crop nudge) while reusing the automatic local analysis cache. You can also set `--size 720|1080` and `--no-auto-split`.

It needs tooldrawer 0.9.0 or later from npm. [Run it](agent-cli.md#reframe-video-local) on a Mac or Windows computer with Google Chrome and H.264 and AAC encoding.

The hosted `reframe_video` call in Claude and ChatGPT is different. It opens the panel described above, and the person chooses the video there.

## What stays on your device

The browser reads the video, runs the models and writes the new file. The video is not uploaded, and faces are used only to place the frame while the tool is open. The browser may keep a temporary copy of an export in private storage while it downloads. If you close the tab, the tool checks for leftover copies the next time you open it. Model and code downloads need a connection. Hugging Face can see those requests, as with any download, but not your video. [Telemetry rules](telemetry.md#rules) cover what usage reports can contain.

## How it picks a frame

1. [Mediabunny](https://mediabunny.dev/) and WebCodecs decode small copies of the frames, and the sound.
2. LeanScene finds the camera cuts. The frame never slides across one.
3. YuNet finds faces and D-FINE Nano finds people. A tracker joins them into one path per person.
4. Silero VAD finds speech. LR-ASD compares each face with the sound to judge who is talking. When two people are in view and no speech is detected, the crop can stay on one person. Pick Split screen or Whole picture to keep both in view.
5. The [planner](../src/tools/reframe-video/planner.js) chooses a layout and a steady path for each scene.
6. WebCodecs encodes the new picture. The sound is kept.

In Chrome on a Mac or Windows computer with a supported graphics card, D-FINE Nano and the part of LR-ASD that reads faces and sound run on the GPU through WebGPU. The other models run on the CPU through WebAssembly. Everything runs on the CPU on phones and tablets, in Safari and Firefox, on Linux and in chat panels. If the GPU gives a wrong answer or stops, the CPU takes over for the rest of the video. [How it chooses](local-runtime-plan.md#how-reframe-video-picks-gpu-or-cpu-exists)

The CPU looks for people less often than the GPU does, so the two can place a frame slightly differently. In a five-minute interview both chose the same people, cuts and layouts, and the frame was never more than about a tenth of its width apart.

The whole-picture mode of the local command needs no models.

## Model files

The browser downloads these from Hugging Face, checks each one against its pinned hash and keeps it in browser storage. None of them are on ToolDrawer’s model mirror. The pins are in [origins.json](../src/tools/reframe-video/origins.json).

| File | Pinned source | Size | License |
| --- | --- | --- | --- |
| D-FINE Nano, people | [onnx-community, `89df95b`](https://huggingface.co/onnx-community/dfine-nano-coco-ONNX/tree/89df95b0e8575ff9879f13351bafe69bbe8e6823) | 15.4 MB | Apache-2.0 |
| LR-ASD TalkSet weights, who is talking | [saracen9, `9a8dada`](https://huggingface.co/saracen9/lr-asd-talkset/tree/9a8dadaaf5ef502b562dbf40e5205109753a03b1) | 3.4 MB | MIT |
| Silero VAD 6.3, speech | [istupakov, `4eb4457`](https://huggingface.co/istupakov/silero-vad-onnx/tree/4eb445749f1adca3812a6a971e870c7d344d733d) | 2.2 MB | MIT |
| LeanScene, camera cuts, two files | [lucasjacks0n, `dd250be`](https://huggingface.co/lucasjacks0n/LeanScene/tree/dd250bec9619b1561579c73a6f62a32f0aee1b78) | 1.6 MB | MIT |
| YuNet 2026may, faces | [pollen-robotics, `2b8e922`](https://huggingface.co/pollen-robotics/face_detection_yunet_2026may/tree/2b8e922362946a0db67e861bae0f77826980effd) | 0.2 MB | MIT |

LR-ASD is published as PyTorch weights. The browser checks the original file, then rebuilds it as two ONNX files on the device with the same weight values.

ToolDrawer serves ONNX Runtime Web and Mediabunny itself. Remove Fillers & Pauses shares both, except the ONNX Runtime build that can use the GPU, which only this tool loads. [All notices for this tool](../public/licenses/reframe-video.txt)

## Before you call it working

Follow the [sample check](sample-checks.md) in desktop Chrome. The sample does not run the models, so also try a longer recording of your own with two people in it. Record the browser, computer and video length. Phones, Safari and Firefox need their own checks. Check the local command separately and open the MP4 it saves.
