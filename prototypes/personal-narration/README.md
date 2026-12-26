# Personal narration consent trial

An offline rehearsal for someone who wants to approve one script, check a preview and decide whether to keep a local copy. It produces a short synthetic tone. It cannot record, accept audio, imitate a voice or speak the script.

Run `node --test prototypes/personal-narration/trial.test.mjs` from the repository root with Node 24. No setup, account, network or model is needed. The test reopens temporary WAVs with the package audio reader and removes them.

## Local prompt contract

- Construct `narrationTrial({ requestConsent, review })` once per trial. Keep both callbacks in trusted local code. Never take decisions from a job, previous run, chat, agent or preference.
- Call `start("garden")` or `start("trail")`. The ID selects a fixed script and its distinct test tone. Any other value cancels pending work and returns `unsupported`.
- Show the notice, script and both unchecked statements. Call the provided `decide(ownVoiceOnly, discloseSynthetic)` on explicit confirmation. Dismissal calls `decide(false, false)`. Only two literal true values on the first decision advance the trial.
- The separate review receives an immutable WAV Blob for playback. Call its own `decide(checkedPreview, saveLocally)` on a deliberate save action. Only `approved` returns the preview and a generic filename to the caller. The caller owns any actual write and should check that the attempt is still current before saving.
- Call `revoke()` on reset or exit. Close prompts, stop playback, release object URLs and drop any copies when the supplied signal aborts. It also aborts on completion, replacement and after two minutes across both steps. Every retry starts over.

This checks the order and scope of decisions. It cannot verify speaker identity or actual listening. A trusted callback can keep a copy or lie. Cancellation cannot retract a released file. The trial has no public entry point, telemetry, persistent history, training or sharing path.
