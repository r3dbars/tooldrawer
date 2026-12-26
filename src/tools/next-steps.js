// One or two tools that can open a finished result without a download.
import { el, button } from "./controls.js";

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
  let busy = false;
  for (const step of steps) {
    const node = button(step.label, async () => {
      if (busy || node.disabled) return;
      busy = true;
      const was = [...row.children].map(child => child.disabled);
      for (const child of row.children) child.disabled = true;
      try {
        const file = await getFile(step);
        if (file instanceof File) ctx.openLocal(step.id, file);
      } catch {
        /* The export already reported the failure. */
      } finally {
        busy = false;
        [...row.children].forEach((child, i) => { child.disabled = was[i]; });
      }
    });
    row.append(node);
  }
  return row;
}
