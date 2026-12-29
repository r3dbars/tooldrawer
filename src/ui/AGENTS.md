# src/ui: the app around the tools

The shell, the tool picker, the shared controls, the page styles and the usage events. It may import `src/tools`, `src/telemetry` and the files directly in `src`. It may not import `src/worker`, `scripts` or `tests` ([why](../../docs/architecture.md#which-folder-may-import-which)).

Before you change what people see, read the [design philosophy](../../docs/app-design.md). Before you add a control, look in the [Kit index](../../docs/component-guide.md#kit).

## Where things are

- `app.js` mounts a tool and switches tools. The list above `def.mount` names every member it uses on a panel. `boot.js` reads the address and starts the page.
- The two entry files are `standalone.js` for the website and `embedded.js` for the chat card. `host-input.js` applies what the chat sends, `host-download.js` saves a file through the chat, and `directory-app.js` carries the messages.
- The website and the card share `template.html`, `studio.css`, `tape-keys.css`, `drawer.css` and four files in `atelier/`: `apps.css`, `picker.css`, `transport.css` and `library.css`. Check both after a change. The rest of `atelier/` and all of `craft/` are for the website only.
- `drawer.js` is the tool picker everywhere. `library.js` is the home screen inside chat. `model-note.js` is the website's model line. `offline.js` and the service worker `offline-worker.js` let the website [open without a connection](../../docs/model-delivery.md#without-a-connection).
- `components/` holds the shared controls. `craft/` adds the command menu, shortcuts, sound cues and skip link. The homepage starts in `src/home/start.js` and loads the tour from `src/home/main.js`. Its HTML is in `../worker/site.js`.
- The website build swaps `app-extras.js` for `app-extras-lazy.js`. Keep their exports the same.

## Events

- Send events through `metrics.js`. Labels, counts and timings only ([the rules](../../docs/telemetry.md#rules)).
- A button needs a `data-td-control` label, and the label must be listed in `src/telemetry/controls/`. A label that is not listed is dropped without an error.
- The collector refuses a whole report over one event, action or label it does not know. Add a new one to `../worker/event-schema.js`, or to `src/telemetry/`, in the same change. A test that drives a panel calls `checkReports()` from `tests/reports.mjs`, which fails on such a report.

## Tests

- `npm run check:fast -- --direct` runs the tests that load your change.
- What people download has a [size limit](../../tests/AGENTS.md#limits-and-snapshots).
- Unit tests run on a stand-in page with no layout, so also run the [matching browser test](../../docs/browser-qa.md#pick-the-smallest-matching-test). `npm run components` shows the shared controls on their own.
