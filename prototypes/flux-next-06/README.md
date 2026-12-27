# Private image history prototype

I have a finished picture. I want to find it after a reload, check the preview and take the PNG into another local tool. This prototype draws synthetic samples without a model, a login or an upload. It adds no route, tool registration or production bundle import.

## Try it offline

Run from the repository root with Node 24 or 26. Unit tests use built-ins. The second command needs the repo's Playwright dependency and desktop Chrome. It loads the demo in a fresh offline profile, intercepts local module requests without starting a server and checks a real download.

```sh
node --test prototypes/flux-next-06/history.test.mjs
npm run loop:slot -- run --owner "image history" -- node prototypes/flux-next-06/browser.mjs
```

For manual review, use an isolated loopback static origin rooted at the checkout and open `/prototypes/flux-next-06/demo.html?td_probe=audit`. Use the same profile, host and port for the return visit.

1. Make a sample. Check the preview and save a PNG. History starts off.
2. Check **Keep new images in this browser** and make two more samples. The newer image appears first. The first sample stays out of history.
3. Reload. Choose **Show saved images** without enabling saves. Reopen the older picture and save it again. Compare the sky and sun with the preview.
4. Delete one image. Try **Clear history**, cancel, then repeat and confirm. Reload and check the list again. The current preview and separate downloads survive history deletion.

## Private integration boundary

Mount `mountHistory(host, reopen)` once per standalone panel. Capture `const remember = history.beginImage()` at the start of a job. Call `void remember(png)` once on its current successful result. Skip cancelled jobs, stale completions and reopened images. Call `history.dispose()` on unmount. A history error must leave the panel's own Save PNG action available.

Pass only trusted, finished canvas PNGs. The component drops filenames, text and EXIF chunks, and never takes a prompt or reference argument. Reopen receives a PNG Blob. The parent owns the active preview and can wrap it as a File with a fixed name for a compatible tool. Check dimensions and size against that tool's limits first. The demo uses a native download link and has no tool switcher, telemetry initialization or host connection.

History stores random IDs and PNGs in one IndexedDB record. The newest contiguous results fit both eight images and 16 MiB of PNG payload. Browser overhead is separate. Files over 16 MiB or 16,777,216 pixels are refused. Storage can be blocked, evicted or cleared. Anyone using this browser profile on the same origin can access the saved pictures. There is no encryption or sync. A picture can itself contain sensitive text or details from a reference.

Opt-in lasts for the mounted panel. Turning it off hides the list, cancels pending saves where still possible and keeps committed entries. **Show saved images** gives access to review and deletion while saving stays off. **Clear history** removes the saved list and leaves the checkbox as set. Other open tabs may still show older previews until refreshed. Close those tabs too on a shared computer.
