# Check a desktop browser before downloading Image Generator

From a trusted development checkout on Windows or macOS, run
`node scripts/qa/flux-device.mjs` in the repository root with Node 24 or 26.
Add `--standard` for the private 4.04 GB Standard text model. The default
checks the 16 GB Original. No dependencies or model files are needed.

1. Open the printed 127.0.0.1 address on that computer in a regular browser
   window. Keep normal security and graphics settings. Leave the terminal open.
2. Choose **Check this browser**. Allow about 20 seconds. The worker checks
   available browser quota for the selected model, writes and removes a
   four-byte test file in private browser storage and tries a tiny WebGPU
   calculation. It stops at the first blocker. No weights, inference or telemetry.
3. Read the advice and optionally copy just the JSON report. Keep console logs,
   screenshots and hardware details private. Repeat in another browser if useful.
   Close the tabs and press Ctrl+C in the terminal.

Example only, with no physical device result implied:

```json
{"os":"Windows","browser":"Edge","size":512,"code":"quota"}
```

OS and browser families are estimates from local browser hints. Chrome and
similar browsers share the Chromium label. A quota failure leaves GPU support
unknown. The temporary origin assumes an empty cache, so available space may
differ from the [local preview](flux-dev.md). A worker failure means the check
couldn't finish. An ok result means a 512 × 512 attempt is reasonable. It
doesn't prove sufficient video memory, image quality, PNG export or support
for larger sizes. The page never sends the report anywhere.
