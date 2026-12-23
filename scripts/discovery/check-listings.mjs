// Read public pages only. A version in prose may describe a previous release.
// Never infer ownership, successful installation or ranking from a page match.
//
//   node scripts/discovery/check-listings.mjs   prints what each listing says about ToolDrawer
import {readFileSync} from "node:fs";
import {readArgs} from "../args.mjs";

readArgs(null, import.meta);
const target = JSON.parse(readFileSync(new URL("../../server.json", import.meta.url))).version;
const pages = [
  "https://glama.ai/mcp/connectors/io.github.r3dbars/tooldrawer",
  "https://lobehub.com/mcp/r3dbars-tooldrawer",
  "https://agenttoolindex.com/changes/346090",
  "https://latlas.dev/en/mcp/io.github.r3dbars/tooldrawer",
  "https://agentcaliper.com/registry/io.github.r3dbars/tooldrawer",
  "https://getmcpindex.com/s/io-github-r3dbars-tooldrawer",
  "https://serverdex.io/server/io-github-r3dbars-tooldrawer",
  "https://ai.tn/mcp/io-github-r3dbars--tooldrawer",
  "https://agentsbytask.com/tools/io-github-r3dbars-tooldrawer",
  "https://boternity.com/fr/mcp-index/server?name=io.github.r3dbars%2Ftooldrawer",
];
const results = await Promise.all(pages.map(async url => {
  try {
    const response = await fetch(url, {signal: AbortSignal.timeout(15000)});
    if (!response.ok) return {url,status:response.status};
    const text = (await response.text()).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g," ").replace(/\s+/g," ");
    const versions = [...new Set(text.match(/\b0\.\d+\.\d+\b/g))];
    return {url, status: response.status, named:/tooldrawer/i.test(text), versions,
      mentionsTarget:versions.includes(target), counts:[...new Set(text.match(/\b\d+ tools\b/gi))]};
  } catch { return {url, status:"unavailable"}; }
}));
console.log(JSON.stringify({at:new Date(),target,results},null,2));
