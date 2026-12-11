import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { boot } from "./app.js";

boot(new App({ name: "tooldrawer", version: "0.4.0" }, {}));
