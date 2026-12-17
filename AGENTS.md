# ToolDrawer

## How we build

**One clear job per tool. Every control should help someone produce, check or keep the result.** Keep the first action obvious, the controls steady under a thumb and the technical choices out of the way.

1. **Before planning or changing anything people see, hear or interact with**, read the [ToolDrawer design philosophy](docs/app-design.md). This includes web and chat, new tools, copy, interaction fixes and changes to loading or output. Identify the person's input, desired result, how they can check it and what they take away.
2. **Before adding a control**, read the [component guide](docs/component-guide.md). Look for the same interaction in Text to Speech or Speech to Text. Reuse shared behavior where it fits. Explain what would become harder for the person if the new control were missing.
3. **Before handoff**, use the relevant [quality checks](docs/tool-quality.md). Try the changed flow with realistic synthetic input. Check the result itself, including the exported file when applicable. Report what you verified, where you tested and any gaps.

When delegating product work, include the user outcome and these guide paths in the brief. Keep durable design decisions in the philosophy and reusable interaction details in the component guide.

## Development and releases

- Work on `dev`. Check the branch and working tree before edits. Keep other people's changes intact. For concurrent work use a short-lived branch off `dev` and integrate it into `dev`.
- Run `npm run dev` for a local preview. Run `npm run check` before handing off. For inference changes also run the browser benchmark and verify real audio output.
- "Commit", "push", "save" and "show me" refer to development only. Push experiments to `origin/dev`. Keep previews local unless Justin requests a shared preview.
- Production requires Justin's explicit request to release or go live. Use `npm run release` on a clean, pushed `dev` and use its exact command for the approved commit. Recheck if the candidate changed. Do not deploy with raw Wrangler or push directly to main.
- After publishing, verify the public site and report the release tag and remaining test gaps. Keep the local checkout on `dev`.
- Keep model execution local. Preserve the no-account flow and avoid adding hosted infrastructure without discussing it with Justin.

## Reproducing user reports

Use [browser QA](docs/browser-qa.md) and `npm run qa -- --list` to find the matching flow. Reproduce the reported action order with synthetic input, verify output contents, and retain regression coverage. Separate standalone browser evidence from simulated MCP host, actual client and production evidence. Keep traces, reports, downloaded results and model caches out of Git.
