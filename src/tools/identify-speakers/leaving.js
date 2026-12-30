import { askBeforeLeaving as askFirst } from "../leaving.js";

/** Leaving the page asks first while names or corrections are not saved. A name counts while it is still being typed. */
export function askBeforeLeaving(ctx, { root, unsaved, labelOf }) {
  const typing = () => {
    const field = document.activeElement;
    return Boolean(field?.classList?.contains("is-chip-name") && root.contains(field) &&
      field.value.trim() && field.value.trim() !== labelOf(field.closest(".is-chip")?.dataset.speakerId));
  };
  askFirst(ctx, () => unsaved() || typing());
}
