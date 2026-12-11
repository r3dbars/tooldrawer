# ToolDrawer development and releases

- Work on `dev`. Check the branch and working tree before edits. Keep other people's changes intact. For concurrent work use a short-lived branch off `dev` and integrate it into `dev`.
- Run `npm run dev` for a local preview. Run `npm run check` before handing off. For inference changes also run the browser benchmark and verify real audio output.
- "Commit", "push", "save" and "show me" refer to development only. Push experiments to `origin/dev`. Keep previews local unless Justin requests a shared preview.
- Production requires Justin's explicit request to release or go live. Use `npm run release` on a clean, pushed `dev` and use its exact command for the approved commit. Recheck if the candidate changed. Do not deploy with raw Wrangler or push directly to main.
- After publishing, verify the public site and report the release tag and remaining test gaps. Keep the local checkout on `dev`.
- Keep model execution local. Preserve the no-account flow and avoid adding hosted infrastructure without discussing it with Justin.

## Reproducing user reports

Use [browser QA](docs/browser-qa.md) and `npm run qa -- --list` to find the matching flow. Reproduce the reported action order with synthetic input, verify output contents, and retain regression coverage. Separate standalone browser evidence from simulated MCP host, actual client and production evidence. Keep traces, reports, downloaded results and model caches out of Git.
