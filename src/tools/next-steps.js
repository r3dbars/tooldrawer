// One or two tools that can open a finished result without a download.
import { el, button, focusIfLost } from "./controls.js";

/** A File the next tool can take, wrapping `blob` without reading it into memory. */
export function resultFile(blob, name, type) {
  if (!(blob instanceof Blob) || !name) return null;
  const kind = type || blob.type;
  if (blob instanceof File && blob.name === name && (!kind || blob.type === kind)) return blob;
  return new File([blob], name, kind ? { type: kind } : undefined);
}

/** A row of next-tool buttons, or null when this panel cannot open another tool. */
export function nextSteps(ctx, steps, getFile) {
  if (typeof ctx.openLocal !== "function" || !steps.length) return null;
  const row = el("div", "tx-next");
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "Open result in another tool");
  let busy, choice = 0;
  function reset() {
    if (!busy) return;
    [...row.children].forEach((child, i) => { child.disabled = busy[i]; });
    busy = null;
  }
  ctx.onInterrupt?.(() => {
    choice++;
    reset();
  });
  for (const step of steps) {
    const node = button(step.label, async () => {
      if (busy || node.disabled) return;
      // A destination can still be loading when another export starts or
      // the editor disables the row because there's nothing left to send.
      const request = ++choice, activation = ctx.activation;
      const current = () => request === choice && !ctx.signal?.aborted && ctx.activation === activation;
      const focused = document.activeElement === node;
      const was = busy = [...row.children].map(child => child.disabled);
      for (const child of row.children) child.disabled = true;
      try {
        const file = await getFile(step);
        if (file instanceof File && current()) {
          reset();
          ctx.openLocal(step.id, file, () => current() && !node.disabled);
        }
      } catch {
        /* The export already reported the failure. */
      } finally {
        // A successful switch already released the row. Only a failed export
        // should restore focus lost when the pressed key was disabled.
        if (busy === was) {
          reset();
          if (focused && current() && !document.querySelector("dialog[open]"))
            focusIfLost(node, null, { preventScroll: true });
        }
      }
    });
    row.append(node);
  }
  return row;
}
