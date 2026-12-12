import { pageData, renderGuide } from "../guides.js";
import { HOSTED_MCP_URL, CLI_COMMANDS } from "../connectors.js";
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

export function injectAppRouteMeta(html, pathname, origin) {
  const tool = liveTools().find(t => t.path === pathname);
  const { title, description, url, image, schema } = pageData(tool.id, origin);
  const head = `<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${escapeHtml(url)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="ToolDrawer">
<meta property="og:image" content="${escapeHtml(image)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="alternate" type="text/markdown" href="${escapeHtml(url)}.md" title="Markdown guide">
<link rel="alternate" type="application/json" href="/tools.json" title="ToolDrawer tool catalog">
<script type="application/ld+json">${JSON.stringify(schema).replaceAll("<", "\\u003c")}</script>
<noscript><style>#app,#topbar .add-btn,#standaloneBar{display:none}</style></noscript>`;
  // The embedded MCP document never passes through this renderer.
  return html
    .replace(/<title>.*?<\/title>\s*<meta name="description"[^>]*>/, () => head)
    .replace(/<link rel="icon"[^>]*>/, '<link rel="icon" type="image/png" sizes="96x96" href="/favicon.png">')
    .replace("<body>", '<body class="standalone">')
    .replace('id="topbar" aria-label="ToolDrawer" hidden', 'id="topbar" aria-label="ToolDrawer"')
    .replace('class="intro" id="intro" hidden', `class="intro${tool.id === "voice" ? " speaker" : ""}" id="intro"`)
    .replace("<h1></h1>", () => `<h1>${escapeHtml(tool.name)}</h1>`)
    .replace("<p></p>", () => `<p>${escapeHtml(tool.tagline)}</p>`)
    .replace("<!--TOOL_GUIDE-->", () => `<noscript><p class="js-notice">Enable JavaScript to run the tool on your device. <a href="/docs">Read the docs</a></p></noscript>
      <section id="tool-guide" data-tool="${tool.id}">
      ${renderGuide(tool.id)}</section>`);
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
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#faf8f4">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${escapeHtml(canonicalUrl)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(canonicalUrl)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="ToolDrawer">
<meta property="og:image" content="${escapeHtml(origin)}/art/drawer.webp">
<meta name="twitter:card" content="summary_large_image">
<link rel="preload" as="font" href="/fonts/inter.woff2" type="font/woff2" crossorigin>
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<link rel="icon" type="image/png" sizes="96x96" href="/favicon.png">
<style>
@font-face{font-family:Inter;src:url(/fonts/inter.woff2) format("woff2");font-weight:100 900;font-display:swap}
:root{
  --paper:#faf8f4;
  --well:#f1ede5;
  --ink:#141413;
  --soft:#3f3c37;
  --mute:#645f57;
  --signal:#f2542d;
  --accent:#ae3817;
  --line:#dfdbd2;
  --sans:Inter,-apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;
  --mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;
  --gutter:clamp(16px,4vw,32px);
}
*,*::before,*::after{box-sizing:border-box}
html{background:var(--paper);-webkit-text-size-adjust:100%;scroll-padding-top:80px}
body{
  padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
  margin:0;color:var(--soft);font:400 1rem/1.65 var(--sans);letter-spacing:-.012em;
  -webkit-font-smoothing:antialiased;overflow-wrap:anywhere;
}
::selection{color:var(--ink);background:#ffd7c6}
a{color:var(--ink);text-decoration-color:var(--signal);text-underline-offset:.2em;text-decoration-thickness:1px}
a:hover{color:var(--accent);text-decoration-thickness:2px}
:focus-visible{outline:2px solid var(--accent);outline-offset:4px}
.skip{position:absolute;top:-10rem;left:var(--gutter);background:var(--paper);padding:8px 12px;z-index:2}
.skip:focus{top:8px}
.topbar{position:sticky;top:env(safe-area-inset-top);z-index:1;background:var(--paper);border-bottom:1px solid var(--line)}
.topbar-inner,.foot-inner{
  width:min(100% - 2 * var(--gutter),960px);margin:auto;
  display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0 24px;
}
.topbar-inner{padding:10px 0}
.brand{
  display:inline-flex;align-items:center;gap:8px;min-height:44px;
  font-size:1.375rem;font-weight:810;letter-spacing:-.064em;text-decoration:none;
}
.brand:hover{color:var(--ink)}
.brand svg{width:28px;height:28px;flex:none}
.nav,.foot-links{display:flex;align-items:center;flex-wrap:wrap;gap:0 clamp(14px,2vw,24px)}
.nav a,.foot-links a{
  display:inline-flex;align-items:center;min-height:44px;
  color:var(--mute);font-size:.875rem;font-weight:530;text-decoration:none;
}
.nav a:hover,.foot-links a:hover{color:var(--accent);text-decoration:underline;text-underline-offset:5px}
.nav a[aria-current]{color:var(--ink);font-weight:680;text-decoration:underline 2px var(--signal);text-underline-offset:7px}
.content{width:min(100% - 2 * var(--gutter),720px);margin:auto;padding:clamp(32px,5vw,60px) 0}
.eyebrow,.tag,.meta{font:500 .78rem/1.45 var(--mono);letter-spacing:0}
.eyebrow{
  display:flex;align-items:center;gap:10px;margin:0 0 14px;
  font-size:.72rem;letter-spacing:.09em;text-transform:uppercase;color:var(--accent);
}
.eyebrow::before{content:"";width:24px;height:2px;background:var(--signal)}
h1,h2,h3,strong{color:var(--ink)}
h1,h2,h3{text-wrap:balance}
h1{margin:0 0 16px;font-size:clamp(2rem,6vw,3.5rem);line-height:1.04;letter-spacing:-.06em;font-weight:770}
.lead{margin:0;max-width:62ch;font-size:clamp(1.0625rem,2vw,1.1875rem);line-height:1.55;letter-spacing:-.021em}
h2{
  margin:32px 0 10px;padding-top:22px;border-top:1px solid var(--line);
  font-size:clamp(1.25rem,3.2vw,1.5rem);line-height:1.24;letter-spacing:-.036em;font-weight:690;
}
h3{margin:24px 0 6px;font-size:1.125rem;line-height:1.35;letter-spacing:-.025em;font-weight:665}
p{margin:0 0 12px;text-wrap:pretty}
strong{font-weight:640}
code{font:.86em/1.5 var(--mono);color:var(--ink);background:var(--well);padding:2px 4px;border-radius:4px;letter-spacing:0}
.codebox{
  display:flex;align-items:center;justify-content:space-between;gap:8px 16px;
  margin-top:14px;padding:6px 6px 6px 14px;border:1px solid var(--line);border-radius:10px;background:var(--well);
}
.codebox code{min-width:0;padding:5px 0;user-select:all;-webkit-user-select:all}
.codebox .copy{flex:none;margin-left:auto}
.copy-status{margin:6px 0 0;font-size:.875rem;color:var(--soft)}
.copy-status:empty{margin:0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,295px),1fr));gap:12px 28px;margin-top:20px}
.card{min-width:0;border-top:1px solid var(--line);padding:16px 0 8px}
.card-head{display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:4px 10px}
.tag{display:block;color:var(--accent)}
.availability{font-size:.75rem;font-weight:550;color:var(--mute)}
.card h3{margin:8px 0 0}
.card p{margin:8px 0 0;font-size:.9375rem;line-height:1.5}
.card .prompt{color:var(--ink);padding-left:12px;border-left:2px solid var(--line)}
.card .meta{font-size:.75rem;color:var(--mute);margin-top:12px}
.cta-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:20px}
.btn,.copy{
  display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 16px;
  border:1px solid var(--ink);border-radius:8px;cursor:pointer;
  font:620 .875rem/1.3 var(--sans);letter-spacing:-.015em;text-decoration:none;
  background:var(--ink);color:var(--paper);
}
.btn.secondary{color:var(--ink);background:transparent;border-color:#bcb6ab}
.btn:hover,.copy:hover{background:var(--accent);border-color:var(--accent);color:white}
.btn:active,.copy:active{background:var(--ink);color:white}
.copy{min-width:6.5rem}
.copy.command{min-width:9.25rem}
.copy[hidden]{display:none}
.callout,.slogan{margin:22px 0;padding:2px 0 2px 16px;border-left:3px solid var(--signal);font-size:.9375rem}
.callout p{margin:0}
.foot{border-top:1px solid var(--line)}
.foot-inner{padding:16px 0 24px;font-size:.8125rem;color:var(--mute)}
.foot-brand{display:inline-flex;align-items:center;gap:8px}
.foot-brand svg{width:20px;height:20px;flex:none}
.foot-links a{font-size:inherit}
@media (max-width:720px){
  html{scroll-padding-top:12px}
  .topbar{position:static}
  .topbar-inner{padding:6px 0}
  .nav,.foot-links{width:100%;justify-content:space-between;gap:0 8px}
  .nav a{font-size:.8125rem}
  .foot-inner{row-gap:8px}
}
@media (max-width:420px){
  .nav a:first-child{display:none}
  .btn{flex:1 1 auto;font-size:.8125rem;padding-inline:9px}
  .codebox{padding:10px;flex-direction:column;align-items:stretch}
  .codebox code{font-size:.8125rem}
  .copy{width:100%}
}
</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="topbar">
  <div class="topbar-inner">
    <a class="brand" href="/" aria-label="${escapeHtml(BRAND_NAME)} home">
      ${BRAND_ICON}
      <span>${escapeHtml(BRAND_NAME)}</span>
    </a>
    <nav class="nav" aria-label="Primary">${navLinks}</nav>
  </div>
</header>
<main class="content" id="main" tabindex="-1">
  ${bodyHtml}
</main>
<footer class="foot">
  <div class="foot-inner">
    <span class="foot-brand">${BRAND_ICON}<span>${escapeHtml(BRAND_SLOGAN)}</span></span>
    <div class="foot-links">
      <a href="/">Home</a>
      <a href="/docs">Docs</a>
      <a href="/privacy">Privacy</a>
      <a href="/support">Support</a>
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
          <span class="availability">${isLive ? "Ready now" : "Coming soon"}</span>
        </div>
        <h3>${isLive ? `<a href="${escapeHtml(href)}">${escapeHtml(tool.fullName || tool.name)}</a>` : escapeHtml(tool.fullName || tool.name)}</h3>
        <p>${escapeHtml(tool.tagline || tool.description || "")}</p>
        ${isLive && tool.examplePrompt ? `<p class="prompt">"${escapeHtml(tool.examplePrompt)}"</p>` : ""}
        ${meta ? `<p class="meta">${meta}</p>` : ""}
      </div>`;
}

function copyBlock(value, kind) {
  return `<div class="codebox">
      <code>${escapeHtml(value)}</code>
      <button type="button" class="copy ${escapeHtml(kind)}" aria-live="polite" hidden>Copy ${escapeHtml(kind)}</button>
    </div>
    <p class="copy-status" role="status"></p>`;
}

export function renderDocsPage(origin) {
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
    ${copyBlock(HOSTED_MCP_URL, "URL")}
    <h3>Claude</h3>
    <p>On the web or desktop, open <strong>Customize → Connectors</strong>. Choose <strong>Add custom connector</strong>, paste the URL and select <strong>No sign-in</strong>. Enable ToolDrawer in chat. Claude supports <a href="https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude">interactive tools on iOS and Android</a>.</p>
    <p>Claude Free allows one custom connector. Team and Enterprise workspaces may need an owner to add it. <a href="https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp">Claude setup guide</a></p>
    <p>For a smaller set of transcription and document tools, use <code>https://tooldrawer.app/mcp/claude</code> instead. Ask Claude to open ToolDrawer home to browse the tools.</p>
    <h3>ChatGPT</h3>
    <p>On the web, open <strong>Plugins</strong>, select <strong>+</strong> and choose <strong>Add custom MCP server</strong>. Name it ToolDrawer, paste the URL, choose no authentication and review the permissions before creating the plugin. Install it, then type <strong>@</strong> in a new chat and select ToolDrawer.</p>
    <p>Availability depends on your account and workspace settings. Your workspace administrator may need to enable custom connections. <a href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt">ChatGPT setup and availability</a></p>
    <p>If your chat can’t show a tool, open its link in your browser or choose a tool below.</p>

    <div class="callout">
      <p><strong>Working with private files?</strong> Ask to open the tool first. Your chat provider receives anything you put in chat. ToolDrawer’s remote server receives tool arguments, including any text your assistant sends. The assistant gets local results only when you choose <strong>Send to chat</strong> in a supported tool. <a href="/privacy">How sharing works</a></p>
    </div>

    <h2 id="tools">MCP tools and example prompts</h2>
    <p>Agents can read the <a href="/tools.json">JSON tool catalog</a>, <a href="/llms.txt">guide index</a> or <a href="/llms-full.txt">all tool guides</a>. Each live entry includes the MCP call name and a browser link. Calls open an interactive tool. The user chooses files on their device and decides whether to share results.</p>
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
    <p>In Cursor, VS Code, LM Studio or a terminal client, add the URL above with Streamable HTTP and no authentication. If your client can’t show an interactive app, ask for the tool’s <code>webUrl</code>.</p>
    ${CLI_COMMANDS.map(({ name, cmd }) => `<h3>${name}</h3>${copyBlock(cmd, "command")}`).join("")}
    <script>
      for (const button of document.querySelectorAll(".copy")) {
        const code = button.previousElementSibling;
        const status = button.parentElement.nextElementSibling;
        const label = button.textContent;
        let timer;
        button.hidden = false;
        button.addEventListener("click", async () => {
          clearTimeout(timer);
          status.textContent = "";
          button.textContent = label;
          try {
            await navigator.clipboard.writeText(code.textContent);
            button.textContent = "Copied";
            timer = setTimeout(() => { button.textContent = label; }, 2400);
          } catch {
            status.textContent = "Use the Copy menu, ⌘C or Ctrl+C to copy the selected text.";
            window.getSelection()?.selectAllChildren(code);
          }
        });
      }
    </script>
  `;

  return renderShell({
    title: "Claude & ChatGPT MCP Server Documentation | ToolDrawer",
    description:
      "Connect ToolDrawer to Claude or ChatGPT, try example prompts for each MCP tool, and learn how local file processing and chat sharing work.",
    pathname: "/docs",
    origin,
    activeNav: "docs",
    bodyHtml,
  });
}

export function renderSupportPage(origin) {
  return renderShell({
    title: "Support | ToolDrawer", description: "Help with ToolDrawer, private files, downloads and chat connectors.",
    pathname: "/support", origin, activeNav: "support",
    bodyHtml: `<h1>ToolDrawer support</h1>
    <p>For help, privacy requests or a security concern, email <a href="mailto:hello@tooldrawer.app">hello@tooldrawer.app</a>. Include the tool name, device and the step that failed. Keep recordings, private documents and account details out of your message.</p>
    <h2>Get started in chat</h2>
    <p><a href="/docs">Connect ToolDrawer</a> without a ToolDrawer account. Ask “Open ToolDrawer” and try a sample. Choose your private files in the panel. Your assistant can see files attached to the conversation.</p>
    <h2>A tool will not start</h2>
    <p>First use downloads a model. Keep the panel open until it finishes. If the chat blocks local processing, <a href="/">open the same tool in your browser</a> and choose the file again. Your file does not move between the two.</p>
    <h2>I cannot save or share a result</h2>
    <p>Use Copy if the host blocks a download. Send to chat shares a reviewed result where supported. A successful send can update the assistant’s context without a new message.</p>
    <h2>Check your device</h2>
    <p>Open ToolDrawer home inside the panel and expand Device &amp; privacy. Review the diagnostic summary before copying it. No report is sent automatically.</p>`,
  });
}

export function renderPrivacyPage(origin) {
  const bodyHtml = `
    <p class="eyebrow">Privacy Policy</p>
    <h1>What stays on your device?</h1>
    <p class="lead">Effective December 11, 2026. ToolDrawer processes files you choose inside a tool on your device. Chat messages and remote tool calls travel over the network.</p>

    <div class="callout">
      <p><strong>For sensitive material,</strong> open a tool directly in your browser and paste text or choose a file there. Anything you attach or type in chat already goes to your chat provider.</p>
    </div>

    <h2>1. Accounts and tracking</h2>
    <p>ToolDrawer requires no account, email address or API key. Cloudflare can collect page performance data such as page paths and load times. ToolDrawer does not use advertising pixels or session recorders.</p>

    <h2>2. Local processing</h2>
    <p>ToolDrawer runs its models in your browser or the interactive view inside your chat app. Files you select there and audio you record there stay on your device during processing.</p>
    <p>Redact suggests masks and can miss details. Review every page and black out anything else before saving or sharing.</p>

    <h2>3. Remote MCP requests</h2>
    <p>When your assistant calls a tool, it sends the tool name and arguments to <code>${escapeHtml(origin)}/mcp</code>. These can include search words for <code>find_tool</code>, a tool ID for <code>open_tool</code>, or a draft for <code>read_aloud</code>, <code>redact</code>, <code>audiobook</code>, <code>compare</code>, <code>client_check</code>, <code>cluster</code> or <code>fit_thread</code>. ToolDrawer sends the tool details back to your chat provider. A prefilled link can contain text, so review it before sharing.</p>

    <h2>4. Model and library downloads</h2>
    <p>Cloudflare R2 serves public models from <code>models.tooldrawer.app</code>. Your browser can also fetch model files and the optional sample clip from Hugging Face (<code>huggingface.co</code>, <code>*.hf.co</code>, <code>*.xethub.hf.co</code>), public face and sound models from Google Cloud Storage (<code>storage.googleapis.com</code>) and JavaScript runtime modules from jsDelivr (<code>cdn.jsdelivr.net</code> or <code>fastly.jsdelivr.net</code>). Those third-party hosts receive standard HTTP request metadata (such as your IP address and browser user agent) when delivering static files, subject to their own privacy policies. None of your personal text or audio is sent to them.</p>

    <p><a href="https://models.tooldrawer.app/licenses/sources.txt">Model sources and licenses</a> include <a href="https://huggingface.co/onnx-community/ormbg-ONNX">OR-MBG</a>, <a href="https://huggingface.co/Xenova/whisper-tiny.en">Whisper Tiny</a>, <a href="https://github.com/tesseract-ocr/tesseract">Tesseract</a>, <a href="https://github.com/xiph/rnnoise">RNNoise</a>, <a href="/licenses/kokoro.txt">Kokoro (Apache 2.0)</a> and <a href="/licenses/moonshine.txt">Moonshine Tiny (MIT)</a>. See also <a href="/licenses/compact.txt">audio, photo, translation and document model credits</a>.</p>
    <h2>5. Browser cache storage</h2>
    <p>Your browser can save model files, voice presets and the public sample clip locally. Your browser may remove them to free up space. This data stays on your device and can be deleted at any time using the Clear Cache button inside ToolDrawer or your browser's site data settings.</p>

    <p>The tool library stores favorite and recent tool IDs on this device where allowed. You can remove stars and clear recent tools under Device &amp; privacy. Clearing site data also removes these preferences. Copy diagnostics includes capability flags and the last recorded issue category, never your file contents.</p>
    <h2>6. Local-only microphone usage</h2>
    <p>Microphone access is only requested if you explicitly press Record inside the Audio Transcriber. Recorded audio is decoded and transcribed in local browser memory and is discarded when you clear the take or close the tab. Audio is never streamed to a remote server.</p>

    <h2>7. Sharing results with chat</h2>
    <p>Choosing <strong>Save via chat app</strong> passes the exported file to your host for download. If you select <strong>Stop waiting</strong>, the host may still finish saving the file. To keep it entirely outside the host, use the website. Choose <strong>Send to chat</strong> to share a result with your assistant. This adds the result text and related details, such as the selected Voice narrator, to the assistant’s context. You may see no new message in the conversation. Your provider’s privacy policy applies to what you share.</p>

    <h2>8. Infrastructure</h2>
    <p>The static web shell and stateless MCP endpoint (<code>${escapeHtml(origin)}/mcp</code>) are served through Cloudflare Workers. Standard transient network logs may be handled by Cloudflare for routing and abuse protection. ToolDrawer does not persist tool inputs or outputs in any database.</p>

    <h2>9. Contact</h2>
    <p>Questions or privacy requests? Email <a href="mailto:hello@tooldrawer.app">hello@tooldrawer.app</a> or visit <a href="/support">ToolDrawer support</a>.</p>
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
    <p>ToolDrawer's source code is released under the <strong>MIT License</strong> by its maintainers. The open-weight models loaded by your browser (${modelList}) remain subject to their own open-source model licenses.</p>

    <h2>2. Provided as is</h2>
    <p>ToolDrawer is provided free of charge on an "as is" and "as available" basis, without warranties of any kind, express or implied, including fitness for a particular purpose, accuracy of transcriptions or speech, or uninterrupted availability. Tools marked "coming soon" are plans, not promises.</p>

    <h2>3. Your content and responsibility</h2>
    <p>Because processing happens locally on your own device, you keep full ownership of and responsibility for any text, recordings, audio files, or transcripts you process with ToolDrawer. You are responsible for making sure you have the rights and consent needed to record or transcribe any audio you load.</p>

    <h2>4. Acceptable use</h2>
    <p>Do not abuse the hosted Worker endpoint with automated denial-of-service traffic or use ToolDrawer to violate applicable laws.</p>

    <h2>5. Limitation of liability</h2>
    <p>To the maximum extent permitted by law, ToolDrawer and its maintainers are not liable for any direct, indirect, incidental, or consequential damages arising out of your use of, or inability to use, the site, MCP connector, or locally cached models.</p>

    <h2>6. Changes and contact</h2>
    <p>We may update these terms as new local tools are added to the drawer. Continued use after an update means you accept the updated terms. Questions? Reach out at <a href="mailto:hello@tooldrawer.app">hello@tooldrawer.app</a> or visit <a href="/support">ToolDrawer support</a>.</p>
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
