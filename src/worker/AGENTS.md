# src/worker: the server

One Cloudflare Worker serves the pages and the hosted MCP server, and collects usage events. It never runs a model and never receives a person's file. It may import `src/tools`, `src/telemetry`, the files directly in `src`, and the agent skills in `packages/tooldrawer/src/skills.mjs`. It may not import `src/ui`, `scripts` or `tests` ([why](../../docs/architecture.md#which-folder-may-import-which)).

## Where things are

- `index.js` answers every request: first usage events, `/mcp` and static files, then named pages in one `switch (pathname)`, then task and tool pages. It also has the redirects, `tools.json` and the sitemap. `mcp.js` is the MCP server, and the descriptions agents read are its `DRAWER_TOOLS` and `CALLABLE_TOOLS`. What both need is in `shared.js`.
- The homepage's body is `site.js` and its `<head>` is `landing.js`. Its script and styles are `start.client.js` and `start.css` in `src/ui/atelier/`.
- `pages.js` draws the tool pages, docs, help, privacy, terms and the 404 page. The words on a tool page are in `../guides.js` and `../examples.js`. `tools-page.js` is `/tools`. `/install` is `public/install.html`, and `install-md.js` is its Markdown twin.
- `discovery.js` writes the Markdown pages and `llms.txt`. `server-card.js` holds what `/mcp/server-card` and `/.well-known/ai-catalog.json` return. `status.js` puts together `/api/status`.
- `catalog.js` holds the tool list and its search. It also ships to the browser, through `src/tools/intent.js`, so its size counts there too. `find-tool-search.js` ranks the answers of `find_tool`.
- `observability.js` checks events from the website and the card against `event-schema.js` and passes them on. `mcp-analytics.js` does the same for MCP calls, and `local-events.js` for reports from the npm package. `panel-ticket.js` signs a card's permission to report.
- `html.generated.js` is made by `npm run build:ui`. Git ignores it. Never edit it.

## Tests

- `npm run check:fast -- --direct` runs the tests that load your change. `npm run dev` serves the Worker on your computer.
- `tests/mcp-snapshot.test.mjs` keeps a hash of every MCP reply. If you meant to change one, update the snapshot ([step 7](../../docs/mcp-tools.md#steps)).
- After you change a tool description, run `npm run tools:grade` ([tool grading](../../docs/tool-grading.md)).
- The collector refuses an event, action or label it does not know. Add a new one to `event-schema.js`, or to `src/telemetry/`, in the same change.
- Never deploy from here with Wrangler. Production goes through [`npm run release`](../../AGENTS.md#development-and-releases).
