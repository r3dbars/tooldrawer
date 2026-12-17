# Tool quality checklist

A tool passes only when automation and a person both pass it. Record them separately.

Start with the [ToolDrawer design philosophy](app-design.md) and [component guide](component-guide.md) when designing or changing a tool.

## Shared website controls

The home page, directory, help pages and standalone apps use the styles and interaction helpers in [craft](../src/ui/craft/). [The site build](../scripts/site-assets.mjs) chooses which groups each page gets. The embedded MCP resource has its own size limit and stays separate.

- Change colors, spacing, focus and timing in the shared tokens first. Keep browser controls usable in forced colors and reduced motion.
- Use the studio controls for input, progress, recovery and export. Test busy, empty, interrupted and ready states on a narrow screen.
- Register safe commands in [actions.js](../src/ui/craft/actions.js). Use a fixed label and the existing control. Close the dialog and recheck availability before invoking the command. Keep private content, destructive actions and automatic sharing out of the menu.
- Use one cue per deliberate action. Honor the sound switch. Test recording, playback, cross-tab changes and silent failures. A sound must never be the only feedback.

## Automation

```sh
npm run check
npm run qa -- --grep "@craft"
npm run qa -- voice.spec.mjs podcast-example.spec.mjs botanical-example.spec.mjs demo-links.spec.mjs everyday.spec.mjs
```

Record the revision, browser, device and counts of passed, failed and skipped tests. The speed checks measure warm interactions to a visible frame. Track cold model startup separately. The audio test compares speech and pause levels in exported files. Listen for artifacts too.

## Human review for each tool

Run `npm run dev`. Use light and dark, phone and desktop widths, mouse, keyboard only, and Reduce Motion.

- [ ] Labels and errors are short and plain.
- [ ] Tab order is logical, focus is visible, and Escape closes menus.
- [ ] Nothing jumps or shifts while the result loads.
- [ ] No sound plays on hover. With Reduce Motion on, nothing animates.
- [ ] Switching tools keeps your drafts and history.
- [ ] Reloading leaves no input stored.
- [ ] The download matches what is shown on screen.

## Human review for the first five

- [ ] **/voice** Type two sentences and play them. The speech is clear and complete. Seeking works, including on a touch screen, and the WAV you download plays.
- [ ] **/transcribe** Record or upload a short clip. The words match the audio and the timestamps line up.
- [ ] **/cutout** Upload a photo with a clear subject. The edges are clean and the background in the PNG is transparent.
- [ ] **/clean-audio** Upload noisy speech. The noise goes down, the voice is not muffled, and the file length is unchanged.
- [ ] **/upscale** Upload a small image. It gets larger and sharper with no visible tile seams, and transparency is kept.

## Record

| Tool | Automated (commit, counts) | Human (who, device, browser, date) | Notes |
|---|---|---|---|
| voice | | | |
| transcribe | | | |
| cutout | | | |
| clean-audio | | | |
| upscale | | | |

Leave cells blank until run. Use synthetic or public samples, and keep recordings, reports and results out of Git.
