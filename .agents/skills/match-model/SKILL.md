---
name: match-model
description: Compare a converted or shrunk model with the original model's saved answers inside the browser runtime ToolDrawer ships, on the processor and on the graphics card (WebGPU). Finds silent wrong numbers, names the first wrong layer and says what each device should use. Use after convert-model and after every change to a model file.
---

Input: an ONNX file and the `cases/` folder from convert-model. Output: `$trial/match.json`. Work from the repo root after `npm ci`. Take a heavy-job slot.

```sh
M=.agents/skills/match-model/scripts
npm run loop:slot -- run --owner match-model -- node "$M/match.mjs" --model "$trial/convert/model.onnx" --cases "$trial/convert/cases" --out "$trial/match.json"
```

It opens the installed Chrome, runs every case twice on each backend and compares with the original, not with the other backend.

## Reading it

- `verdict` **pass**: right numbers in Chrome on a real card. **review**: right numbers, with the gaps listed. **blocked**: the processor path is wrong or did not run. Fix that before anything else.
- `desktop` and `phone` say which backend to ship. Phones always get `wasm`, the processor, until a physical phone passes ([device QA](../../../docs/device-qa.md)). A card that fails makes the tool slower on computers. It does not fail the model.
- `wholeOnCard: false` means the runtime left operations on the processor. Then `desktop` stays `wasm`. Look at `leftBehind`.
- The run refuses to judge cases that are too alike, results that change between two runs, blanks and values that are not numbers.

`pass` allows a relative error of 0.001. A healthy copy lands near 0.000001, so read the number, not only the word.

## The graphics card is wrong

Some cards give wrong numbers without an error. Find the first layer that is off:

```sh
"$LAB/env/bin/python" .agents/skills/convert-model/scripts/graph.py tap "$trial/convert/model.onnx" "$trial/tapped.onnx"
node "$M/match.mjs" --model "$trial/tapped.onnx" --cases "$trial/convert/cases" --trace
```

Narrow it with `graph.py tap --after LAST_GOOD --before FIRST_WRONG`, then rewrite that operation in the recipe. If two tries do not fix it, ship on the processor.

A tool that does use the card needs the same guard as the tools here: check a drawn input against stored answers before the person's file, and fall back to the processor ([how](../../../docs/local-runtime-plan.md#how-background-remover-picks-gpu-or-cpu-exists)). Take that input and its answers from these cases.

## Copies with changed weights

Exact numbers are no longer the question. The job is. Write a scorer that reads both outputs the way the tool will: the words, the boxes, the mask, the pitch. It returns `{ pass, ... }`, and it must turn away another case's answer.

```sh
node "$M/match.mjs" --model small.onnx --cases "$trial/convert/cases" --changed-weights --scorer "$trial/score.mjs"
```

## Without Chrome or a card

`--host node` runs the same runtime and the same WebGPU code without a browser. Set `TD_WEBGPU` to an installed `webgpu` package. The verdict stays at review, because no browser ran.
