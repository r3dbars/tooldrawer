// How a website visit arrived, as two fixed labels on the visit's first
// page_viewed. Runs in the browser only. The referrer and the page address are
// read here and reduced to labels; no host name, path, query or link leaves
// the page. The collector also checks both labels (src/worker/event-schema.js).
import { REF_CATS, VIA_LABELS } from "./vocab.js";

const VIA_SET = new Set(VIA_LABELS);
const REF_SET = new Set(REF_CATS);

// Host names mapped to a category, by exact name or a parent domain. Kept to
// search engines, chat assistants, MCP directories, package registries, code
// hosts and large social sites. Chat assistants come first because some share
// a parent domain with a search engine. Anything unlisted is `other`.
const HOSTS = [
  ["ai_chat", ["chatgpt.com", "chat.openai.com", "claude.ai", "gemini.google.com", "bard.google.com",
    "copilot.microsoft.com", "perplexity.ai", "chat.mistral.ai", "grok.com", "poe.com", "chat.deepseek.com",
    "meta.ai", "chat.qwen.ai", "kimi.com"]],
  ["mcp_dir", ["glama.ai", "registry.modelcontextprotocol.io", "modelcontextprotocol.io", "mcpservers.org",
    "pulsemcp.com", "lobehub.com", "mcp.so", "smithery.ai", "hub.docker.com", "mcpmarket.com", "cursor.directory",
    "mcp.directory"]],
  ["npm", ["npmjs.com", "npmjs.org", "npm.im"]],
  ["github", ["github.com", "github.io", "githubusercontent.com"]],
  ["search", ["bing.com", "duckduckgo.com", "search.yahoo.com", "baidu.com", "ecosia.org", "search.brave.com",
    "startpage.com", "kagi.com", "qwant.com", "naver.com", "seznam.cz", "sogou.com"]],
  ["social", ["x.com", "twitter.com", "t.co", "reddit.com", "news.ycombinator.com", "linkedin.com", "lnkd.in",
    "facebook.com", "instagram.com", "threads.net", "threads.com", "bsky.app", "mastodon.social", "youtube.com",
    "youtu.be", "producthunt.com", "discord.com", "tiktok.com"]],
];
// Search engines that run one site per country: google.com, google.de, google.co.uk, yandex.ru.
const SEARCH_RE = /(?:^|\.)(?:google|yandex)\.(?:com?\.)?[a-z]{2,3}$/;

const under = (host, domain) => host === domain || host.endsWith("." + domain);

// The category for one referrer address. `self` is this site's host name.
export function refCategory(referrer, self = "") {
  if (typeof referrer !== "string" || !referrer) return "direct";
  let url;
  try { url = new URL(referrer); } catch { return "other"; }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  // The Google app on Android sends its package name instead of a web address.
  if (url.protocol === "android-app:") return host === "com.google.android.googlequicksearchbox" ? "search" : "other";
  if (url.protocol !== "https:" && url.protocol !== "http:") return "other";
  if (!host) return "other";
  const own = typeof self === "string" ? self.toLowerCase() : "";
  if ((own && host === own) || under(host, "tooldrawer.app")) return "internal";
  for (const [cat, domains] of HOSTS) if (domains.some(d => under(host, d))) return cat;
  if (SEARCH_RE.test(host)) return "search";
  return "other";
}

// The listing label from `?via=`, only when it is one of ours.
export function viaLabel(search) {
  let value;
  try { value = new URLSearchParams(typeof search === "string" ? search : "").get("via"); } catch { return undefined; }
  if (typeof value !== "string") return undefined;
  value = value.trim().toLowerCase();
  return VIA_SET.has(value) ? value : undefined;
}

// Both labels for this page load. Never throws.
export function entryFields({ referrer, search, self } = {}) {
  const out = { ref_cat: "other" };
  try { out.ref_cat = refCategory(referrer, self); } catch {}
  if (!REF_SET.has(out.ref_cat)) out.ref_cat = "other";
  const via = viaLabel(search);
  if (via) out.via = via;
  return out;
}

// Take `via` out of the visible address so a copied or shared link does not
// carry it on. Any value is removed, ours or not, under any letter case. Other parameters and the
// fragment stay. Returns whether the address changed.
export function stripVia(loc = globalThis.location, hist = globalThis.history) {
  try {
    if (!loc?.search || typeof hist?.replaceState !== "function") return false;
    const params = new URLSearchParams(loc.search);
    const keys = [...new Set([...params.keys()].filter(k => k.toLowerCase() === "via"))];
    if (!keys.length) return false;
    for (const k of keys) params.delete(k);
    const rest = params.toString();
    hist.replaceState(hist.state, "", (loc.pathname || "/") + (rest ? "?" + rest : "") + (loc.hash || ""));
    return true;
  } catch {
    return false;
  }
}
