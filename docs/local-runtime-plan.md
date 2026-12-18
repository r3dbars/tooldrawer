# From a local tool to a repeatable workflow

The first milestone is a person making a voiceover, revising it and keeping a WAV. The same person should be able to open a second local assistant and transcribe that WAV without downloading the same weights again. Use public model files in a shared local directory. Keep the user's drafts, takes and permissions separate. A second assistant needs the user to choose the output file.

## Reproduce the desktop workflow

From the repository root with Node 24 and the package dependencies installed, use a dedicated cache. The preparation commands can download public model files. Add `--offline` to preparation to require existing verified copies.

```sh
export TOOLDRAWER_CACHE_DIR="$PWD/dist/local-runtime-demo/models"
mkdir -p dist/local-runtime-demo
runToolDrawerLocalDemo() { node packages/tooldrawer/bin/tooldrawer.mjs "$@"; }
runToolDrawerLocalDemo cache prepare speak --voice af_heart
runToolDrawerLocalDemo cache prepare transcribe
runToolDrawerLocalDemo speak "The red kite sailed over the dunes." --voice af_heart --offline -o dist/local-runtime-demo/kite.wav
runToolDrawerLocalDemo transcribe dist/local-runtime-demo/kite.wav --offline --json
runToolDrawerLocalDemo cache status --json
```

Listen to the WAV and compare the returned words with the script. Then run `npm --prefix packages/tooldrawer test` to exercise the separate stdio server using an SDK client. To try two coding assistants, configure each with the [local checkout command](agent-cli.md#running-from-a-local-checkout) and the same absolute cache directory. Restart both and repeat the task with a different script. Require a fresh output, no download and a transcript that matches. A successful SDK test alone cannot establish compatibility with a signed-in app.

## Priorities and evidence

1. **Remove repeat work.** The local CLI and stdio servers share verified files on disk. A running process can also reuse a loaded speech model. Test a cold cache, a new process with cached files, a new script in a warm process and a replay separately. Measure the time from submitting the request to first playable audio, plus time to the complete WAV. Never count replay as fresh generation.
2. **Prove startup on phones.** On one device per host, run a fixed short sentence, a new sentence in that card, a fresh card in the same chat, a different chat and a fresh card after restarting the host. Record the build, bytes actually transferred, verified cache hits, tap to playback, errors and audible output. Keep missing byte counts unknown. A desktop stdio process cannot provide a storage partition for a mobile chat. Where the host denies storage, benchmark smaller verified assets and in-card reuse separately. Preserve the user's chosen voice.
3. **Test the six workflows.** Use the [fleet planner](qa-fleet.md) before scheduling hardware. For each release, validate the result using the checks below. Keep real client results separate from simulated hosts. Start with synthetic inputs and retain only aggregate measurements.
4. **Make extension repeatable.** Start with one new first-party workflow using the public JavaScript API. Declare it in the catalog, map CLI and MCP arguments, and require the same validation, cancellation, privacy and output checks. Test a second independently authored workflow before freezing an external API. Review permissions and packaging before enabling third-party code.

| Workflow | Evidence of a useful output |
| --- | --- |
| Speech | Listen to the saved WAV and compare spoken words with the script. |
| Transcription | Check names and numbers against the recording and subtitle times against the audio. |
| Audio cleanup | Compare pauses and speech levels, then listen for clipped endings. |
| Cutouts | Check edge transparency, fine details and shadows over two backgrounds. |
| Documents | Inspect redaction pixels, re-run OCR and check preserved totals. Require human review for missed names and addresses. |
| Spreadsheets | Inspect row alignment and totals after export. Keep image/PDF extraction distinct from parsing a quoted CSV. |

## Decision rules

Use five seconds for cold speech and one second for a different script on a warm model as targets. Report median and p95 with sample counts, failures, cancellations and stalls by host and device. Label small or heavily loaded samples exploratory. Keep page startup, model download and generation separate. The browser model benchmark times whole fixture generation. A playback event confirms the player started, while audible quality needs a listener.

Use existing content-free diagnostics to separate runs, results, playback, copy, attempted downloads and confirmed saves. Never interpret missing diagnostics as success or join identities across hosts. Measure repeat workflows within a card where possible. The local package remains free of analytics.

Only promote a compression experiment as lossless after reproducing the original file digest. For compact alternatives, separately test intelligibility, voice quality, memory use and time to first playback on target hardware. Count the decoder and any uncached dependencies in cold transfer costs.
