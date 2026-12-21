import { installSkip } from "./skip.js";
import { installFeedback } from "./feedback.js";

installSkip();
if (location.pathname !== "/") {
  installFeedback(document.querySelector("footer .foot-links") || document.querySelector("footer"));
}

import { control, metric, startMetrics } from "../metrics.js";
const page = location.pathname.slice(1).replace(/\/$/, "");
if (["tools","docs","support","terms","privacy","pro","compare-apps"].includes(page)) {
  startMetrics(page);
  if (page === "tools") {
    const links = [...document.querySelectorAll("#tools a.tool")];
    document.addEventListener("click", e => {
      const link = e.target.closest?.("#tools a.tool");
      if (link) metric("action_taken","tool_card",{tool:link.dataset.tool,rank:links.indexOf(link)+1});
    });
  }
  if (page === "docs") document.addEventListener("docs-copy", e => {
    metric("action_taken",e.detail ? "copied" : "copy_failed", {target:e.target.matches(".command") ? "code" : "mcp"});
  });
}

if (page === "") {
  startMetrics("home");
  const list = document.querySelector(".tool-shortcuts");
  list?.addEventListener("click", event => {
    const card = event.target.closest("a[data-tool-card]");
    if (event.isTrusted && card) {
      control("atelier.featured_tool", { tool: card.dataset.tool, index: [...list.children].indexOf(card) + 1 });
    }
  });
}
