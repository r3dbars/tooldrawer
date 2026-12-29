---
name: convert-model
description: Turn a Hugging Face model that has no browser version into one ONNX file and prove it gives the original's numbers. Also checks an ONNX file a repo already ships. Use after rights are clear and before match-model. It converts files on this computer and uploads nothing.
---

Work from the repo root with a trial folder outside Git. `$trial` holds intake.json from new-tool. Rights come first: download no weights until rights.json passes.

## What you leave behind

`$trial/convert/model.onnx`, `$trial/convert/cases/` and `$trial/convert/receipt.json` with verdict `pass`. The cases are the original model's own answers. Every later step is judged against them, so choose them with care.

## Set up once

Use a private Python environment outside Git. Python 3.12 or 3.13, about 6 GB of disk.

```sh
C=.agents/skills/convert-model/scripts
python3 -m venv "$LAB/env" && "$LAB/env/bin/python" -m pip install -r "$C/requirements.txt"
"$LAB/env/bin/python" "$C/selftest.py"
```

## Steps

1. **Pick the files.** From the pinned commit take one weight file, config.json and any processor or tokenizer files. Prefer safetensors. Check each file's SHA-256 against intake.json.
2. **Read the weights as data.** `weights.py` copies safetensors through its own reader. It reads a PyTorch zip by walking the pickle's records and never loads it, so nothing inside can run. It refuses everything else. Do not get past a refusal with `torch.load`.

   ```sh
   "$LAB/env/bin/python" -I "$C/weights.py" "$trial/files/model.pth" "$trial/weights.safetensors" --list
   ```

3. **Write a recipe.** A short Python file of your own, outside Git. Build the network from a well-known library when it has this architecture. Otherwise read the model's published code as text and write the forward pass yourself. Never import or run a file from the model's repo. `export.py --help` shows the shape of a recipe. The weights must load strictly: one missing or extra name means the network is wrong.
4. **Choose at least three cases.** Use inputs like the ones people will bring, made in code. Give them different answers, include a hard one, one with nothing to find, and another input size if the size can change. Mark at least one `holdout` and do not look at it while you fix things.
5. **Export.** It runs the original, saves its answers, then tries four exporters in order. A rung counts only when ONNX Runtime matches the original on every case.

   ```sh
   "$LAB/env/bin/python" "$C/export.py" recipe.py "$trial/weights.safetensors" "$trial/convert" --model "$model" --revision "$revision"
   ```

   When the repo already has an ONNX file add `--existing path/to/model.onnx`. Same check, no export.
6. **Read the graph's risks** in receipt.json, then fix the sizes you can. A changed file needs its own check, so export again with `--existing fixed.onnx`.

   ```sh
   "$LAB/env/bin/python" "$C/graph.py" prepare "$trial/convert/model.onnx" "$trial/fixed.onnx" --dim batch=1
   ```

## A model in several parts

An encoder and decoder, or a detector and a reader, need one recipe and one folder each: `convert/encoder/`, `convert/decoder/`. Check each part alone, then check the whole job in the tool's own adapter, because small errors add up between parts. Keep loops, sampling, beam search, thresholds and drawing in `core.js`. The run tracker follows one main file, so name the largest part `convert/` and list the others in receipt notes.

## What the original's answers cannot show

- **Preparing the input.** Resizing, sample rates, normalization, padding and tokenizers are the most common reason for a model that matches here and fails in the tool. Save the processor's own output for one real input as a case, then compare `core.js` with it number by number.
- **A wrong rewrite.** When you wrote the network yourself, matching your own rewrite proves only the export. Also reproduce one published example or a number from the card, and write down which.

## When it fails

receipt.json lists `next`, taken from `failures.json`, in the order to try. For any other error:

```sh
node "$C/failures.mjs" --stage convert --log error.txt
```

Try each step once. When the list is used up, stop, say what was tried and offer the next candidate. When you find a fix that is not on the list, add a row to `failures.json` in the same change. Name the error's own words, never a private file or person.
