// A file of its own, so a tool page only downloads it with a result.

// Ask before a reload, Back or a closed tab drops a finished result. Website only: a chat app
// does not let a card do this. Nothing is asked once unsaved() says there is nothing to lose.
export function askBeforeLeaving(ctx, unsaved) {
  if (!ctx.isStandalone?.()) return;
  const shown = new AbortController();
  addEventListener("beforeunload", event => {
    if (!unsaved()) return;
    event.preventDefault();
    // Older browsers only look at this.
    event.returnValue = true;
  }, { signal: shown.signal });
  ctx.cleanup(() => shown.abort());
}
