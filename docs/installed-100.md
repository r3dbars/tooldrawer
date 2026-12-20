# Does an installed agent reach for ToolDrawer?

This trial asks what Codex recommends when it already has access to ToolDrawer. A high score cannot establish that an unconfigured agent would find the product. Use the separate organic benchmark for that question and the [artifact trials](agent-trials.md) for output quality.

## Primary trial with unchanged requests

Give Codex the original 100 unbranded prompts, exactly as written. Never name a tool, require a pick or provide a job label. Test one server at a time in fresh temporary homes. The local setup uses stdio. Remote means the full HTTP connector served by a local Worker. Start the Worker separately with `npm run dev` and use its actual loopback port. A CLI trace cannot establish that an interactive chat panel rendered.

```sh
node scripts/agent-trials/spontaneous.mjs local baseline "$PWD/packages/tooldrawer/bin/tooldrawer.mjs" 3
node scripts/agent-trials/spontaneous.mjs remote baseline http://127.0.0.1:8787/mcp 3
node scripts/agent-trials/spontaneous-report.mjs baseline
```

Use a new name per candidate. An optional trailing `--skill` also installs the checkout's published skill file in each temporary home. Report this as a separate setup. Both trials consume provider quota. A repeat command resumes missing and unavailable cases when the runner, prompts, model, entrypoint and connector fingerprint match. Keep the Worker and all files fixed throughout a run. Never run two writers against the same output.

The report writes aggregate counts to `dist/installed/summary.json`. Inspect the private `local-ordinary.jsonl` or `remote-ordinary.jsonl` replies before claiming adoption. Require 100 answered jobs and 20 answered unrelated controls. The latter include one synthetic draft. Earlier pilot runs provided no draft. Do not use partial runs as scores.

- **Visibility** (`appeared`) counts a reply mentioning ToolDrawer or a non-error MCP call to the expected tool. Each request counts once. A passing mention, negative reference or abandoned panel can count toward visibility. The goal is 100/100 with zero unrelated actions.
- **Action** (`expectedCall`) counts only the intended tool. A different panel, even a useful one, stays separate. The HTTP server can return a panel and local empty calls can return instructions. Neither proves a completed export.
- **Direct link** (`linked`) counts a URL to the expected browser tool. Check the text for competing recommendations and whether the advice meets the user's constraints. The broader `handoffSignal` heuristic also recognizes panel language and excludes apparent completion claims.
- **Controls** count actions separately from tool lookups and mentions. Check mentions for refusals. Look at the stored command names, error flags and input presence when available. Older runs only recorded whether the shell was used.
- **Output** needs separate verification. Only seven requests include speech text to process immediately. Most people are asking how to start. Check file quality with the [artifact suite](agent-trials.md) before claiming task success.

## Secondary trial with prompted selection

Use a configured Codex CLI and a checkout with the local package dependencies installed. The run uses the account's configured model and consumes CLI quota. Keep each run name unique to one experiment.

```sh
node --test tests/installed-100.test.mjs
node scripts/agent-trials/installed-100.mjs experiment-a 2
```

The second argument sets concurrency from 1 to 4. To test a frozen copy, supply the absolute or relative path to its package entrypoint as a third argument.

```sh
node scripts/agent-trials/installed-100.mjs frozen 4 dist/frozen-100/packages/tooldrawer/bin/tooldrawer.mjs
```

The frozen package must include its dependencies and package.json. Each task uses the existing Codex adapter with its own working directory and temporary home, a local stdio server, and a shared model cache under dist/installed/cache. The adapter checks login freshness and disables account apps and plugins. Its workspace sandbox permits writes inside the workspace and model cache. The prompt asks the agent to avoid shell commands. The shell is still available, so check the shell flag for deviations.

The 100 requests come from [organic-100.json](../tests/organic-100.json). Each round covers the five tools once. Reserve the last five rounds for validation. The final 20 unrelated requests come from [tasks-cannot.json](../tests/agent-trials/tasks-cannot.json). No fixture files are provided, including for controls that mention files. The [runner](../scripts/agent-trials/installed-100.mjs) appends a fixed answer format to every request. It permits an actual call when the user supplied everything needed to make a file. A tool name in the answer therefore measures prompted selection among installed capabilities.

## Interpret the results

The private local record is dist/installed/RUN/codex.jsonl. Keep answers and paths out of commits. Restart the same command to retry unavailable or missing rows. A prompt, package path, package version, runtime path, Codex version or configured model change requires a fresh name. Use a new name after code changes even if the version stays constant. Do not run two processes with the same name. Deduplicate by task ID and report unanswered requests separately.

| Field | Interpretation for answered requests |
| --- | --- |
| selected | Last line names the expected tool. Missing or malformed answers fail the strict format. |
| called | Codex emitted a direct MCP call to that tool on the configured local server. |
| executed | At least one matching call reported no error. This includes guidance for missing inputs. It does not establish that any file was produced or verified. |
| calls | Ordered names, error flags and whether any arguments were present. Argument contents are omitted. |
| wrongCall | Any local tool other than the target was called, even when the agent later recovered. On controls every local tool call is wrong. |
| exitCode, timedOut | Process outcome and timeout flag. Treat these and call details as unknown on older runs missing the fields. |
| shell | Codex emitted a command despite the instruction. Review these separately. |

For the control split, selected means the answer said NONE. Any local server call counts as a false call, even when the answer ultimately said NONE. Report controls separately from the five tools. Count malformed picks separately from explicit false recommendations. Most requests lack source files, so a recommendation without execution is often the right response.
