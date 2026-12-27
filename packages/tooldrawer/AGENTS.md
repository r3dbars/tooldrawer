# packages/tooldrawer: the npm package

The `tooldrawer` command and its local MCP server. People install it on its own, so nothing in `bin` or `src` may import a file outside this folder ([why](../../docs/architecture.md#which-folder-may-import-which)). [Maintaining the package](../../docs/agent-cli.md#maintaining-the-package) says what each file does and how to add a tool. Run the commands below from the root of the repository.

## Files made by a command

Never edit these here.

| Files | Command |
| --- | --- |
| `src/shared/` | `node scripts/sync-cli-shared.mjs` copies them from the app's `src/`. Edit them there |
| `src/skills.generated.json` | `node scripts/build-agent-skills.mjs`, from `public/.well-known/agent-skills/` |
| `src/video-runtime/` | `npm run build:video-cli`. Git ignores it. In a checkout, `edit-video` and `reframe-video` need it |

## Easy to get wrong

- The package has its own dependencies: `npm ci --prefix packages/tooldrawer`.
- It supports Node.js 20.12, which is older than the version the rest of the repository uses.
- A tool's input is written down in three places: `src/catalog.mjs`, the command in `src/cli.mjs` and the MCP tool in `src/mcp-server.mjs`. Change all three. `defineTool` and `inspectRegisteredTools` in `src/core/tool-contract.mjs` map CLI flags and MCP input from the catalog schema and check every registered tool.
- With `--json`, stdout holds one JSON object. While the MCP server runs, stdout holds only protocol messages. Send everything else to stderr.
- Never replace a person's file unless they asked for it. In `src/core/io.mjs`, `assertOutputPathAllowed` checks the path and `writeOutputFile` saves. `atomicWriteFile` replaces any file without asking.
- `npm publish` is a production release. Only when Justin asks.

## Tests

- One file: `node --test packages/tooldrawer/test/cli.test.mjs`. That one, `cache.test.mjs`, `mcp-quality.test.mjs` and `tool-contract.test.mjs` need no model.
- `npm run check:fast -- --direct` picks the ones your change needs.
- `npm test --prefix packages/tooldrawer` runs them all. The first run downloads the models. On a computer with ffmpeg and a Chrome that can save MP4, that includes the video models, over half a gigabyte.
