import "./info.js";
import { installSkip } from "./skip.js";
import { installDirectory } from "./directory.js";
import { control, startMetrics } from "../metrics.js";

installSkip();
const page = location.pathname.slice(1).replace(/\/$/, "");
if (page === "tools") installDirectory();

if (page === "") {
  startMetrics("home");
  const list = document.querySelector("#drawerList");
  list?.addEventListener("click", event => {
    const card = event.target.closest("button[data-tool]");
    if (event.isTrusted && card) {
      control("atelier.featured_tool", { tool: card.dataset.tool, index: Number(card.dataset.i) + 1 });
    }
  });
}
