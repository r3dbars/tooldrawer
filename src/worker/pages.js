import { HOSTED_MCP_URL } from "../connectors.js";
import { BRAND, TOOLS_CATALOG } from "./catalog.js";

const EM_DASH = /\u2014/g;

function clean(value) {
  return String(value ?? "").replace(EM_DASH, " - ");
}

function escapeHtml(value) {
  return clean(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const BRAND_NAME = typeof BRAND?.name === "string" && BRAND.name ? clean(BRAND.name) : "ToolDrawer";
const BRAND_SLOGAN =
  typeof BRAND?.slogan === "string" && BRAND.slogan
    ? clean(BRAND.slogan)
    : "Your AI is the brain. ToolDrawer is the hands.";
const BRAND_ICON =
  typeof BRAND?.iconSvg === "string" && BRAND.iconSvg.trim().startsWith("<svg")
    ? clean(BRAND.iconSvg)
    : '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3" fill="#161513"/><rect x="9" y="11" width="6" height="2" rx="1" fill="#f2542d"/></svg>';

function catalog() {
  return Array.isArray(TOOLS_CATALOG) ? TOOLS_CATALOG.filter(Boolean) : [];
}

function liveTools() {
  return catalog().filter((tool) => tool.status === "live");
}

function upcomingTools() {
  return catalog().filter((tool) => tool.status === "soon");
}

const APP_ROUTE_META = {
  ...Object.fromEntries(liveTools().map(tool => [tool.path, {
    path: tool.path, title: tool.name + " | ToolDrawer", description: tool.tagline,
  }])),
  "/": {
    path: "/",
    title: "ToolDrawer | Free Local AI Tools in Your Browser and AI Chat",
    description:
      "Use free tools in your browser or open them from Claude and ChatGPT over MCP. Files you choose in ToolDrawer are processed on your device.",
  },
  "/voice": {
    path: "/voice",
    title: "Kokoro Voice Reader | ToolDrawer",
    description:
      "Paste a draft, email, or article into Kokoro Voice to hear it on your device. Choose a voice, adjust playback, and export a WAV file.",
  },
  "/transcribe": {
    path: "/transcribe",
    title: "Private Audio Transcriber | ToolDrawer",
    description:
      "Transcribe MP3, M4A, WAV, OGG, WebM, MP4 files or live microphone recordings 100% on your device with Moonshine-Tiny. Free, private, zero server uploads.",
  },
};

export function injectAppRouteMeta(html, pathname, origin) {
  const meta = APP_ROUTE_META[pathname] || APP_ROUTE_META["/"];
  const canonicalUrl = `${origin}${meta.path}`;
  const tags = [
    `<title>${escapeHtml(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtml(meta.description)}">`,
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}">`,
    `<meta property="og:title" content="${escapeHtml(meta.title)}">`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}">`,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="ToolDrawer">`,
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${escapeHtml(meta.title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(meta.description)}">`,
  ].join("\n");

  if (/<title>[\s\S]*?<\/title>/i.test(html)) {
    return html.replace(/<title>[\s\S]*?<\/title>/i, () => tags);
  }
  return html.replace(/<\/head>/i, () => `${tags}\n</head>`);
}

function renderShell({ title, description, pathname, origin, activeNav, bodyHtml }) {
  const canonicalUrl = `${origin}${pathname}`;
  const navLinks = [
    { href: "/", label: "Home", key: "home" },
    { href: "/voice", label: "Voice", key: "voice" },
    { href: "/transcribe", label: "Transcribe", key: "transcribe" },
    { href: "/docs", label: "Docs", key: "docs" },
    { href: "/privacy", label: "Privacy", key: "privacy" },
    { href: "/terms", label: "Terms", key: "terms" },
  ]
    .map(
      (item) =>
        `<a href="${item.href}"${item.key === activeNav ? ' aria-current="page"' : ""}>${item.label}</a>`
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#faf8f4">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${escapeHtml(canonicalUrl)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(canonicalUrl)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="ToolDrawer">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(BRAND_ICON)}">
<style>
@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}
:root{
  --paper:#faf8f4;
  --card:#ffffff;
  --well:#f3f0e9;
  --ink:#161513;
  --soft:#45423d;
  --mute:#615e58;
  --signal:#f2542d;
  --signal-soft:rgba(242,84,45,.08);
  --local:#1c8552;
  --local-soft:rgba(28,133,82,.09);
  --line:rgba(22,21,19,.10);
  --line-strong:rgba(22,21,19,.16);
  --sans:Inter,-apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;
  --mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;
}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--paper);color:var(--ink);font-family:var(--sans);-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale}
body{min-height:100dvh}
a{color:var(--ink);text-decoration-color:rgba(22,21,19,.3);text-underline-offset:3px;transition:color .15s,text-decoration-color .15s}
a:hover{color:var(--signal);text-decoration-color:var(--signal)}
.topbar{
  position:sticky;top:0;z-index:5;
  background:rgba(250,248,244,.92);backdrop-filter:saturate(1.4) blur(10px);-webkit-backdrop-filter:saturate(1.4) blur(10px);
  border-bottom:1px solid var(--line);
}
.topbar-inner{
  max-width:820px;margin:0 auto;padding:12px 20px;
  display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;
}
.brand{
  display:inline-flex;align-items:center;gap:9px;
  font-size:22px;font-weight:810;letter-spacing:-.064em;text-decoration:none;color:var(--ink);
}
.brand:hover{color:var(--ink)}
.brand svg{width:29px;height:29px;flex:none}
.nav{display:flex;flex-wrap:wrap;align-items:center;gap:2px}
.nav a{
  font-size:13px;font-weight:500;color:var(--mute);text-decoration:none;
  padding:6px 10px;border-radius:8px;transition:color .15s,background .15s;
}
.nav a:hover{color:var(--ink);background:rgba(22,21,19,.05)}
.nav a[aria-current="page"]{color:var(--ink);background:var(--card);box-shadow:0 0 0 1px var(--line),0 1px 2px rgba(22,21,19,.06)}
.content{max-width:820px;margin:0 auto;padding:44px 20px 40px}
.eyebrow{
  display:inline-flex;align-items:center;gap:8px;margin:0 0 12px;
  font:600 11px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--signal);
}
.eyebrow::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--signal)}
h1{margin:0 0 14px;font-size:46px;line-height:1.08;letter-spacing:-.06em;font-weight:790;color:var(--ink)}
.lead{margin:0 0 24px;font-size:17px;line-height:1.6;color:var(--soft);max-width:640px}
h2{
  margin:36px 0 12px;padding-top:22px;border-top:1px solid var(--line);
  font-size:19px;line-height:1.3;letter-spacing:-.018em;font-weight:650;color:var(--ink);
}
h3{margin:20px 0 6px;font-size:15px;line-height:1.35;font-weight:650;color:var(--ink)}
p{margin:0 0 13px;font-size:15px;line-height:1.65;color:var(--soft)}
ul,ol{margin:0 0 16px;padding-left:20px;color:var(--soft)}
li{margin:0 0 8px;font-size:15px;line-height:1.6}
li strong,p strong{color:var(--ink)}
.codebox{
  margin:12px 0 16px;padding:13px 15px;border-radius:12px;
  background:var(--well);border:1px solid var(--line);
  font:400 13px/1.55 var(--mono);color:var(--ink);overflow-x:auto;white-space:pre;
}
code{
  font-family:var(--mono);font-size:13px;color:var(--ink);
  background:var(--well);padding:2px 6px;border-radius:6px;border:1px solid var(--line);
}
.codebox code{background:none;padding:0;border:0;font-size:inherit}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:14px 0 18px}
.card{
  background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 17px;
  box-shadow:0 1px 2px rgba(22,21,19,.04);
}
.card .tag{
  display:inline-flex;align-items:center;gap:6px;margin-bottom:8px;font:600 11px/1 var(--mono);
  letter-spacing:.06em;color:var(--signal);
}
.card h3{margin:0 0 6px}
.card p{margin:0;font-size:14px;line-height:1.55;color:var(--soft)}
.card p + p{margin-top:8px}
.card p.prompt{color:var(--ink);font-size:14.5px}
.card .meta{font:500 12px/1.4 var(--mono);color:var(--mute)}
.pill{
  display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border-radius:999px;
  font:600 11px/1 var(--mono);letter-spacing:.04em;
}
.pill.live{color:var(--local);background:var(--local-soft)}
.pill.live::before{content:"";width:6px;height:6px;border-radius:50%;background:var(--local)}
.pill.soon{color:var(--mute);background:rgba(22,21,19,.05)}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
.cta-row{display:flex;flex-wrap:wrap;gap:10px;margin:22px 0 6px}
.btn{
  display:inline-flex;align-items:center;gap:8px;padding:10px 15px;border-radius:10px;
  font:600 14px/1 var(--sans);text-decoration:none;
  background:var(--signal);color:#ffffff;
  box-shadow:0 1px 2px rgba(242,84,45,.25),inset 0 1px 0 rgba(255,255,255,.2);
}
.btn:hover{color:#ffffff;filter:brightness(1.05)}
.btn.secondary{background:var(--card);color:var(--ink);box-shadow:0 0 0 1px var(--line-strong),0 1px 2px rgba(22,21,19,.05)}
.btn.secondary:hover{color:var(--ink);background:#fdfcfa;filter:none}
.callout{
  margin:18px 0;padding:15px 17px;border-radius:12px;
  background:var(--local-soft);border:1px solid rgba(28,133,82,.22);
}
.callout p{margin:0;color:var(--ink);font-size:14.5px}
.slogan{
  margin:0 0 22px;padding:12px 15px;border-radius:12px;background:var(--card);border:1px solid var(--line);
  font:500 13px/1.5 var(--mono);color:var(--ink);
}
.slogan strong{color:var(--signal)}
.foot{border-top:1px solid var(--line);background:var(--paper)}
.foot-inner{
  max-width:820px;margin:0 auto;padding:18px 20px 28px;
  display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;
  font:400 12.5px/1.45 var(--mono);color:var(--mute);
}
.foot-brand{display:inline-flex;align-items:center;gap:8px}
.foot-brand svg{width:16px;height:16px;flex:none}
.foot-links{display:flex;flex-wrap:wrap;gap:14px}
.foot a{color:var(--mute);text-decoration:none}
.foot a:hover{color:var(--ink)}
.local-dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--local);margin-right:2px}
@media (max-width:640px){
  .content{padding:30px 16px 28px}
  h1{font-size:35px}
  .lead{font-size:16px}
  .grid{grid-template-columns:1fr}
  .topbar-inner,.foot-inner{padding-left:16px;padding-right:16px}
}
</style>
</head>
<body>
<header class="topbar">
  <div class="topbar-inner">
    <a class="brand" href="/" aria-label="${escapeHtml(BRAND_NAME)} home">
      ${BRAND_ICON}
      <span>${escapeHtml(BRAND_NAME)}</span>
    </a>
    <nav class="nav" aria-label="Primary">${navLinks}</nav>
  </div>
</header>
<main class="content">
  ${bodyHtml}
</main>
<footer class="foot">
  <div class="foot-inner">
    <span class="foot-brand">${BRAND_ICON}<span>${escapeHtml(BRAND_SLOGAN)}</span></span>
    <div class="foot-links">
      <a href="/">Home</a>
      <a href="/docs">Docs</a>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms</a>
      <a href="/llms.txt">llms.txt</a>
    </div>
  </div>
</footer>
</body>
</html>`;
}

function renderCatalogCard(tool) {
  const isLive = tool.status === "live";
  const href = typeof tool.path === "string" && tool.path.startsWith("/") ? tool.path : `/${tool.id}`;
  const meta = [tool.model, tool.size].filter(Boolean).map(escapeHtml).join(" &middot; ");
  return `<div class="card">
        <div class="card-head">
          <span class="tag">${escapeHtml(tool.mcpToolName || tool.id)}</span>
          <span class="pill ${isLive ? "live" : "soon"}">${isLive ? "Ready now" : "Coming soon"}</span>
        </div>
        <h3>${isLive ? `<a href="${escapeHtml(href)}">${escapeHtml(tool.fullName || tool.name)}</a>` : escapeHtml(tool.fullName || tool.name)}</h3>
        <p>${escapeHtml(tool.tagline || tool.description || "")}</p>
        ${isLive && tool.examplePrompt ? `<p class="prompt">"${escapeHtml(tool.examplePrompt)}"</p>` : ""}
        ${meta ? `<p class="meta">${meta}</p>` : ""}
      </div>`;
}

export function renderDocsPage(origin) {
  const mcpUrl = `${origin}/mcp`;
  const escapedMcpUrl = escapeHtml(mcpUrl);
  const live = liveTools();
  const upcoming = upcomingTools();
  const drawerCards = [...live, ...upcoming].map(renderCatalogCard).join("\n      ");

  const bodyHtml = `
    <p class="eyebrow">Documentation</p>
    <h1>How ToolDrawer works</h1>
    <p class="lead">Open a tool in your browser or ask your assistant to open it in chat. Choose your file inside the tool to process it on your device.</p>
    <div class="cta-row">
      <a class="btn" href="/#add-claude">Add to Claude</a>
      <a class="btn secondary" href="/#add-chatgpt">Add to ChatGPT</a>
    </div>

    <h2>Connect to your AI client</h2>
    <p>Use ToolDrawer’s remote MCP server URL. ToolDrawer needs no account or API key.</p>
    <div class="codebox"><code>${escapeHtml(HOSTED_MCP_URL)}</code></div>
    <h3>Claude</h3>
    <p>On the web or desktop, open <strong>Plugins</strong> (formerly <strong>Customize</strong>) and find <strong>Connectors</strong>. Choose <strong>Add custom connector</strong>, paste the URL and select <strong>No sign-in</strong>. Enable ToolDrawer in chat. Claude supports <a href="https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude">interactive tools on iOS and Android</a>.</p>
    <p>Claude Free allows one custom connector. Team and Enterprise workspaces may need an owner to add it. <a href="https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp">Claude setup guide</a></p>
    <h3>ChatGPT</h3>
    <p>On the web, open <strong>Plugins</strong>, select <strong>+</strong> and choose <strong>Add custom MCP server</strong>. Name it ToolDrawer, paste the URL, choose no authentication and review the permissions before creating the plugin.</p>
    <p>OpenAI supports custom MCP connections on the web for Business, Enterprise and Edu. A Business admin or owner must set up the connection. Enterprise and Edu can also authorize members to do this. <a href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt">ChatGPT setup and availability</a></p>
    <p>If your chat can’t show a tool, open its link in your browser or choose a tool below.</p>

    <div class="callout">
      <p><strong>Working with private files?</strong> Ask to open the tool first. Your chat provider receives anything you put in chat. ToolDrawer’s remote server receives tool arguments, including any text your assistant sends. The assistant gets local results only when you choose <strong>Send to chat</strong> in a supported tool. <a href="/privacy">How sharing works</a></p>
    </div>

    <h2>MCP tools and example prompts</h2>
    <p>Ask for any of the ${live.length} ready tools by name, or use these two shortcuts.</p>
    <div class="grid">
      <div class="card">
        <span class="tag">find_tool</span>
        <p>Search the catalog without opening a tool.</p>
        <p class="prompt">"Does ToolDrawer have a tool to transcribe a voice memo?"</p>
      </div>
      <div class="card">
        <span class="tag">open_tool</span>
        <p>Open a ready tool by its <code>tool_id</code>, such as <code>voice</code>.</p>
        <p class="prompt">"Open ToolDrawer’s voice reader so I can paste my draft."</p>
      </div>
      ${drawerCards}
    </div>

    <h2>How local model caching works</h2>
    <p>Your browser downloads the model a tool needs and can reuse it on later visits. Private windows and some chat apps may need to download it again. Clear cached files in your browser’s site data settings.</p>

    <h2>Other MCP clients</h2>
    <p>In Cursor, VS Code, LM Studio or a terminal client, add the URL above as a remote HTTP MCP server. If your client can’t show an interactive app, ask for the tool’s <code>webUrl</code>.</p>
    <h3>Claude Code</h3>
    <div class="codebox"><code>claude mcp add --transport http tooldrawer ${escapedMcpUrl}</code></div>
  `;

  return renderShell({
    title: "Documentation | ToolDrawer",
    description:
      "Connect ToolDrawer to Claude or ChatGPT, try example prompts for each MCP tool, and learn how local file processing and chat sharing work.",
    pathname: "/docs",
    origin,
    activeNav: "docs",
    bodyHtml,
  });
}

export function renderPrivacyPage(origin) {
  const bodyHtml = `
    <p class="eyebrow">Privacy Policy</p>
    <h1>What stays on your device?</h1>
    <p class="lead">Effective December 11, 2026. ToolDrawer processes files you choose inside a tool on your device. Chat messages and remote tool calls travel over the network.</p>

    <div class="callout">
      <p><strong><span class="local-dot" aria-hidden="true"></span> For sensitive material,</strong> open a tool directly in your browser and paste text or choose a file there. Anything you attach or type in chat already goes to your chat provider.</p>
    </div>

    <h2>1. Accounts and tracking</h2>
    <p>ToolDrawer requires no account, email address or API key. We do not run analytics trackers, advertising pixels, session recorders or third-party tracking cookies.</p>

    <h2>2. Local processing</h2>
    <p>ToolDrawer runs its models in your browser or the interactive view inside your chat app. Files you select there and audio you record there stay on your device during processing.</p>
    <p>Redact suggests masks and can miss details. Review every page and black out anything else before saving or sharing.</p>

    <h2>3. Remote MCP requests</h2>
    <p>When your assistant calls a tool, it sends the tool name and arguments to <code>${escapeHtml(origin)}/mcp</code>. These can include search words for <code>find_tool</code>, a tool ID for <code>open_tool</code>, or a draft for <code>read_aloud</code>, <code>redact</code> or <code>audiobook</code>. ToolDrawer sends the tool details back to your chat provider. A prefilled link can contain text, so review it before sharing.</p>

    <h2>4. Model and library downloads</h2>
    <p>Cloudflare R2 serves public models from <code>models.tooldrawer.app</code>. Your browser can also fetch model files and the optional sample clip from Hugging Face (<code>huggingface.co</code>, <code>*.hf.co</code>, <code>*.xethub.hf.co</code>) and JavaScript runtime modules from jsDelivr (<code>cdn.jsdelivr.net</code>). Those third-party hosts receive standard HTTP request metadata (such as your IP address and browser user agent) when delivering static files, subject to their own privacy policies. None of your personal text or audio is sent to them.</p>

    <p><a href="https://models.tooldrawer.app/licenses/sources.txt">Model sources and licenses</a> include <a href="https://huggingface.co/onnx-community/ormbg-ONNX">OR-MBG</a>, <a href="https://huggingface.co/Xenova/whisper-tiny.en">Whisper Tiny</a>, <a href="https://github.com/tesseract-ocr/tesseract">Tesseract</a>, <a href="https://github.com/xiph/rnnoise">RNNoise</a>, <a href="/licenses/kokoro.txt">Kokoro (Apache 2.0)</a> and <a href="/licenses/moonshine.txt">Moonshine Tiny (MIT)</a>.</p>
    <h2>5. Browser cache storage</h2>
    <p>Your browser can save model files, voice presets and the public sample clip locally. Your browser may remove them to free up space. This data stays on your device and can be deleted at any time using the Clear Cache button inside ToolDrawer or your browser's site data settings.</p>

    <h2>6. Local-only microphone usage</h2>
    <p>Microphone access is only requested if you explicitly press Record inside the Audio Transcriber. Recorded audio is decoded and transcribed in local browser memory and is discarded when you clear the take or close the tab. Audio is never streamed to a remote server.</p>

    <h2>7. Sharing results with chat</h2>
    <p>Choosing <strong>Save via chat app</strong> passes the exported file to your host for download. To keep it entirely outside the host, use the website. Choose <strong>Send to chat</strong> to share a result with your assistant. This adds the result text and related details, such as a recording’s filename, to the assistant’s context. You may see no new message in the conversation. Your provider’s privacy policy applies to what you share.</p>

    <h2>8. Infrastructure</h2>
    <p>The static web shell and stateless MCP endpoint (<code>${escapeHtml(origin)}/mcp</code>) are served through Cloudflare Workers. Standard transient network logs may be handled by Cloudflare for routing and abuse protection. ToolDrawer does not persist tool inputs or outputs in any database.</p>

    <h2>9. Contact</h2>
    <p>Questions or privacy requests? Email <a href="mailto:hello@tooldrawer.app">hello@tooldrawer.app</a> or open an issue on <a href="https://github.com/r3dbars/tooldrawer/issues" rel="noopener noreferrer">GitHub</a>.</p>
  `;

  return renderShell({
    title: "Privacy Policy | ToolDrawer",
    description:
      "Learn which files ToolDrawer processes locally, what the remote MCP server receives, and how you can share results with your chat provider.",
    pathname: "/privacy",
    origin,
    activeNav: "privacy",
    bodyHtml,
  });
}

export function renderTermsPage(origin) {
  const models = [...new Set(liveTools().map((tool) => tool.model).filter(Boolean))];
  const modelList = (models.length ? models : ["Kokoro-82M", "Moonshine-Tiny"])
    .map((model) => `<code>${escapeHtml(model)}</code>`)
    .join(", ");

  const bodyHtml = `
    <p class="eyebrow">Terms of Use</p>
    <h1>Simple terms for a free local tool drawer.</h1>
    <p class="lead">Effective date: December 11, 2026. ToolDrawer is an open-source, free-to-use local AI toolbox served from ${escapeHtml(origin)}.</p>
    <p class="slogan"><strong>${escapeHtml(BRAND_NAME)}:</strong> ${escapeHtml(BRAND_SLOGAN)}</p>

    <h2>1. Open-source license</h2>
    <p>ToolDrawer's source code is released under the <strong>MIT License</strong> and is publicly available at <a href="https://github.com/r3dbars/tooldrawer" rel="noopener noreferrer">github.com/r3dbars/tooldrawer</a>. The open-weight models loaded by your browser (${modelList}) remain subject to their own open-source model licenses.</p>

    <h2>2. Provided as is</h2>
    <p>ToolDrawer is provided free of charge on an "as is" and "as available" basis, without warranties of any kind, express or implied, including fitness for a particular purpose, accuracy of transcriptions or speech, or uninterrupted availability. Tools marked "coming soon" are plans, not promises.</p>

    <h2>3. Your content and responsibility</h2>
    <p>Because processing happens locally on your own device, you keep full ownership of and responsibility for any text, recordings, audio files, or transcripts you process with ToolDrawer. You are responsible for making sure you have the rights and consent needed to record or transcribe any audio you load.</p>

    <h2>4. Acceptable use</h2>
    <p>Do not abuse the hosted Worker endpoint with automated denial-of-service traffic or use ToolDrawer to violate applicable laws.</p>

    <h2>5. Limitation of liability</h2>
    <p>To the maximum extent permitted by law, ToolDrawer and its maintainers are not liable for any direct, indirect, incidental, or consequential damages arising out of your use of, or inability to use, the site, MCP connector, or locally cached models.</p>

    <h2>6. Changes and contact</h2>
    <p>We may update these terms as new local tools are added to the drawer. Continued use after an update means you accept the updated terms. Questions? Reach out at <a href="mailto:hello@tooldrawer.app">hello@tooldrawer.app</a> or via <a href="https://github.com/r3dbars/tooldrawer/issues" rel="noopener noreferrer">GitHub Issues</a>.</p>
  `;

  return renderShell({
    title: "Terms of Use | ToolDrawer",
    description:
      "ToolDrawer Terms of Use: MIT open-source license, as-is free local AI tools, and user responsibility.",
    pathname: "/terms",
    origin,
    activeNav: "terms",
    bodyHtml,
  });
}
