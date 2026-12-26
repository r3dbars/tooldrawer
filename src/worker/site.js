import * as build from "./html.generated.js";
import { desktopBeta, websiteApps } from "../website.js";
import { siteTools as tools } from "./site-tools.js";
import { landingHead } from "./landing.js";

const json = data => JSON.stringify(data).replaceAll("<", "\\u003c");

const toolLinks = tools.map(t => `<a href="${t.path}" data-tool-card data-tool="${t.id}">${t.name}</a>`).join("");

export function homepage(site, beta = true) {
  const { home, startVersion, tourVersion } = build.DESIGN;
  return landingHead(site) + `</script>
    <script>
      function chapter() {
        if (location.hash === "#add-to-ai") location.replace("#ask");
        if (location.hash === "#why") location.replace("#justin");
        if (${json(Object.keys(websiteApps).map(id => "#m-" + id))}.includes(location.hash)) location.replace("/" + location.hash.slice(3));
      }
      chapter();
      addEventListener("hashchange", chapter);
    </script>
    <style>${home.styles}
      html:not(.js) .rows .obj{display:none}
      #setup-links{display:flex;flex-wrap:wrap;gap:20px;padding-block:40px}
      #setup-links a{text-decoration:underline;text-underline-offset:4px}
    </style>
  </head><body id="top">
    <canvas id="stage" aria-hidden="true"></canvas><canvas id="over" aria-hidden="true"></canvas>
    ${home.header}
    <div id="page"><main id="main">${home.opening}
      <div id="setup-links" class="in">
        <strong id="ask">Add ToolDrawer</strong>
        <a href="/install#chatgpt">ChatGPT</a>
        <a href="/install#claude">Claude</a>
        <a href="/install#agents">Agents &amp; terminal</a>
      </div>
    ${beta && desktopBeta ? `<div class="in"><a class="btn" href="${desktopBeta.path}">${desktopBeta.name} (desktop beta)</a></div>` : ""}</main>${home.footer}</div>
    ${home.gate}
    <div hidden id="sample-links">${toolLinks}</div>
    <script type="module" id="tour" data-module="/tour.js?v=${tourVersion}" src="/start.js?v=${startVersion}"></script>
  </body></html>`;
}

export function stylePage(page, path) {
  if (!build.DESIGN) return page;
  const { directory, pages, pagesJsVersion, pagesClient } = build.DESIGN;
  const tools = path === "/tools";
  const scriptTag = pagesJsVersion
    ? `<script type="module" src="/pages.js?v=${pagesJsVersion}"></script>`
    : `<script type="module">${pagesClient}</script>`;
  return page
    .replace("</head>", () => `<style>${tools ? directory : pages}</style></head>`)
    .replace("</body>", () => `${scriptTag}</body>`);
}
