# tests: unit tests, Worker checks and browser tests

## Where things are

- `*.test.mjs` here and in `voice-loop/` are the unit tests, run by `npm test`. The npm package has its own in `packages/tooldrawer/test/`.
- `alone/` is for tests that time code against limits of a few milliseconds. `npm test` runs them after the others, one at a time. The first unit test job on GitHub does the same.
- `qa/` holds the browser tests. `npm run qa -- --list` names them all, and `npm run qa:required` runs the ones a release needs.
- `mcp-smoke.mjs`, `mcp-client.mjs`, `directory-acceptance.mjs`, `search-smoke.mjs` and `agent-smoke.mjs` check a running Worker. `npm run check` starts one for them.
- The folders of `<tool id>.json` files, such as `queries/`, hold search phrases for `find_tool`. `discovery-sets.mjs` lists them. Read [search measurement](../docs/search-measurement.md) before you change one.
- `fixtures/` holds saved replies and made-up data. `local-package/` helps test the packed npm package. `agent-trials/` holds the tasks for agent trials.
- `source-rules.test.mjs` is the linter. In three seconds it finds names that do not exist or are never used, imports across the wrong folders, code a worker cannot reach, and guides that point at something gone.
- `helpers.mjs` reads files and shows differences. `build-output.mjs` reads the built pages.

## Run them

- `npm run check:fast -- --direct` picks the tests that load your change and builds what they read.
- For one file, run `npm run build:ui` first, then `node --test tests/pauses.test.mjs`. An old build can pass or fail for the wrong reason.
- A browser test needs a heavy-job slot and its own `QA_PORT`. [Pick the smallest one](../docs/browser-qa.md#pick-the-smallest-matching-test).

## Write one

- Add to an existing file when it fits. Run the code and check what it does. A test that only looks for words in a source file breaks on a rename and misses the bug.
- Unit tests stay offline: no model downloads, no live site, no saved logins. Pass in a stand-in. `voice-harness.mjs` runs the Text to Speech panel on a stand-in page and worker.
- Close what a test opens: servers, workers, child processes. A test file that is still running 20 seconds after its last test is stopped as a failure that names what is open (`scripts/test-end.mjs`).
- Use made-up names and `example.com`. Make audio and pictures in code instead of committing them.
- A browser test that runs only when a variable is set needs an entry in `GATES` in `scripts/qa/flows.mjs`. Every live tool needs one `@required` test on the website and one in chat.
- Before a test runs against the live site (`E2E_PROD=1`), read [the audit rules](../AGENTS.md#keep-our-testing-out-of-adoption-metrics).

## Limits and snapshots

- `mcp-snapshot.test.mjs` compares every MCP reply with `fixtures/mcp-responses.json`. If you meant to change one, update the snapshot ([step 7](../docs/mcp-tools.md#steps)).
- `size-budget.test.mjs` limits the website's pages and scripts, and `perf-build-bundle.test.mjs` the chat card. Raise a limit only with the reason in the commit message.
