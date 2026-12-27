import { mountVariations } from "./panel.mjs";

const dispose = mountVariations(document.getElementById("panel"));
window.addEventListener("pagehide", event => {
  if (!event.persisted) dispose();
});
