import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { boot } from "./app.js";

import { installHostDownloads } from "./host-download.js";

const app = new App({ name: "tooldrawer", version: "0.4.0" }, {});
if (self !== top) installHostDownloads(app);
boot(app);
