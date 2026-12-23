// app-extras.js and app-extras-lazy.js export the same API. Source and tests
// import app-extras.js, which loads the library and intent search eagerly, and so
// do the chat panels, which are one file. The website build swaps in
// app-extras-lazy.js for app.js and drawer.js (split-website-tools in
// scripts/build-html.mjs), which loads them as separate chunks on first use.
// tests/app-extras.test.mjs keeps the exports equal.
import { library } from "./library.js";
import { rankTools } from "../tools/intent.js";

const helpers = { rankTools };
export function getIntentHelpers() { return helpers; }
export function loadIntentHelpers() { return Promise.resolve(helpers); }
export function getLibrary() { return library; }
export function loadLibrary() { return Promise.resolve(library); }
