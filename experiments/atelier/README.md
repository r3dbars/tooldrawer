# ToolDrawer design experiment

This local Worker serves an alternate homepage, directory and standalone tool styles. The normal app still handles tool execution. The experiment uses the normal catalog, examples, chat setup instructions and tool pages. It has no production route or analytics configuration.

From the repository root run

```sh
npm run dev -- --config experiments/atelier/wrangler.toml --port 9366 --ip 127.0.0.1 --local --inspector-port 0 --persist-to dist/atelier-local --show-interactive-dev-session=false
```

Open [the experiment](http://127.0.0.1:9366/), [the directory](http://127.0.0.1:9366/tools), [the original homepage](http://127.0.0.1:9366/?classic=1) or [the original tour](http://127.0.0.1:9366/?tour=1). The classic switch only applies to the current URL.

Use the arrow keys on a focused demo button to switch tools. Drag the waveform to seek or the divider to compare images. Press ⌘K, Ctrl+K or / for search. Selecting a title opens the real tool. The demos use prerecorded audio and custom canvas drawings. The daisy and butterfly are interactive illustrations, not model outputs. Each side of the butterfly is drawn from the same formula at a different resolution. The seven rows of the waveform represent 64 amplitude samples from each clip. The local wrapper adds byte-range support for the four sample MP3s so browsers can seek.

[Compare the agent and website](http://127.0.0.1:9366/compare-apps) with any of the five tools. On narrow screens, use the In chat and On the web buttons. This local comparison calls the normal Worker’s tools/call and resources/read methods, applies experimental CSS to the returned HTML, and supplies a simulated ChatGPT host. It uses local sample URLs and the app’s save-data mode to avoid loading both models on open. The Send action updates only the simulated chat. Saving through chat produces a local download. This does not connect a ChatGPT account.

With Chrome installed and the server running, use a second terminal for the local checks.

```sh
node experiments/atelier/test.mjs
npm run check
```

The browser tests block external requests and use a simulated clipboard. They check the connector instructions without installing a connector. The WAV test uses a bundled sample. Route checks verify the catalog, page responses, headings, guides and canonical links. They do not run inference for every tool.

The wrapper reuses HTML fragments from the main Worker. If the production landing page changes, recheck the setup tabs, document head and home links before reusing this experiment.
