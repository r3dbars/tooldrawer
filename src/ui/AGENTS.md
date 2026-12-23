# src/ui: the app around the tools

The shell, the tool picker, the shared controls, the page styles and the usage events. It may import `src/tools`, `src/telemetry` and the files directly in `src`. It may not import `src/worker`, `scripts` or `tests` ([why](../../docs/architecture.md#which-folder-may-import-which)).

Before you change what people see, read the [design philosophy](../../docs/app-design.md). Before you add a control, look in the [Kit index](../../docs/component-guide.md#kit).

## Where things are

- `app.js` mounts a tool, switches tools and calls [what the panel returned](../../docs/component-guide.md#what-a-panel-returns). `boot.js` reads the address and starts the page.
- The two entry files are `standalone.js` for the website and `embedded.js` for the chat card. `host-input.js` applies what the chat sends, `host-download.js` saves a file through the chat, and `directory-app.js` carries the messages.
- The website and the card share `template.html`, `studio.css`, `tape-keys.css`, `drawer.css` and four files in `atelier/`: `apps.css`, `picker.css`, `transport.css` and `library.css`. Check both after a change. The rest of `atelier/` and all of `craft/` are for the website only.
- `drawer.js` is the tool picker everywhere. `library.js` is the home screen inside chat. `model-note.js` is the website's model line.
- `components/` holds the shared controls. `craft/` adds the command menu, shortcuts, tones and skip link. `atelier/start.client.js` is the homepage script. The homepage's HTML is in `../worker/site.js`.
- The website build swaps `app-extras.js` for `app-extras-lazy.js`. Keep their exports the same.

## Events

- Send events through `metrics.js`. Labels, counts and timings only ([the rules](../../docs/telemetry.md#rules)).
- A button needs a `data-td-control` label, and the label must be listed in `src/telemetry/controls/`. A label that is not listed is dropped without an error.

## Tests

- `npm run check:fast -- --direct` runs the tests that load your change.
- `tests/size-budget.test.mjs` limits the website's pages and scripts, and `tests/perf-build-bundle.test.mjs` the chat card. Raise a limit only with the reason in the commit message.
- No unit test draws a page. Run the [matching browser test](../../docs/browser-qa.md#pick-the-smallest-matching-test). `npm run components` shows the shared controls on their own.
