// The one header and footer of every page that is not a tool or the homepage.
// public/page/page.css styles them. The static pages (install and the two model
// pages) hold a copy, and tests/site-shell.test.mjs checks it.
import { wordmarkSvg } from "./brand.js";
import { projectLinks } from "./project-links.js";

export const siteHeader = `<header class="top"><nav aria-label="Primary"><a href="/" aria-label="ToolDrawer home">${wordmarkSvg}</a>${projectLinks}<a class="add-ai" href="/install">Add to AI</a></nav></header>`;
export const siteFooter = `<footer class="foot"><div class="foot-links"><a href="/">Home</a><a href="/support">Help</a><a href="/support#privacy">Privacy</a><a href="/support#terms">Terms</a></div></footer>`;
