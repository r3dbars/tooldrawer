import { connectHost } from "./host-input.js";
import { App } from "@modelcontextprotocol/ext-apps";
import { boot } from "./app.js";

import { installHostDownloads } from "./host-download.js";

const app = new App({ name: "tooldrawer", version: "0.4.0" }, {});
if (self !== top) installHostDownloads(app);
boot(app, { connectHost });
