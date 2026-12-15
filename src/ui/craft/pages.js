import { installDirectory } from "./directory.js";
import { installSkip } from "./skip.js";
import { installFeedback } from "./feedback.js";

installSkip();
installDirectory();
installFeedback(document.querySelector("footer .foot-links") || document.querySelector("footer"));
