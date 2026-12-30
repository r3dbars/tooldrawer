export { control, metric, reportError, startMetrics } from "../metrics.js";
import { installFeedback } from "./feedback.js";

if (location.pathname !== "/") {
  installFeedback(document.querySelector("footer .foot-links") || document.querySelector("footer"));
}

import { metric, startMetrics } from "../metrics.js";
const page = location.pathname.slice(1).replace(/\/$/, "");
if (["tools","docs","support","terms","privacy","pro"].includes(page)) {
  startMetrics(page);
  if (page === "docs") document.addEventListener("docs-copy", e => {
    metric("action_taken",e.detail ? "copied" : "copy_failed", {target:e.target.matches(".command") ? "code" : "mcp"});
  });
}
