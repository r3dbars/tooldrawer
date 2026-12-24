import { installSkip } from "./skip.js";
import { installFeedback } from "./feedback.js";
import { installDirectory } from "./directory.js";

installSkip();
if (location.pathname !== "/") {
  installFeedback(document.querySelector("footer .foot-links") || document.querySelector("footer"));
}

import { control, metric, startMetrics } from "../metrics.js";
const page = location.pathname.slice(1).replace(/\/$/, "");
if (["tools","docs","support","terms","privacy","pro"].includes(page)) {
  startMetrics(page);
  if (page === "tools") installDirectory();
  if (page === "docs") document.addEventListener("docs-copy", e => {
    metric("action_taken",e.detail ? "copied" : "copy_failed", {target:e.target.matches(".command") ? "code" : "mcp"});
  });
}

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
