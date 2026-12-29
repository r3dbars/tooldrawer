import * as build from "./html.generated.js";
import { desktopBeta, websiteApps } from "../website.js";
import { siteTools as tools } from "./site-tools.js";
import { landingHead } from "./landing.js";

const json = data => JSON.stringify(data).replaceAll("<", "\\u003c");

const toolLinks = tools.map(t => `<a href="${t.path}" data-tool-card data-tool="${t.id}">${t.name}</a>`).join("");

export function homepage(site, beta = true) {
  const { home, startVersion, tourVersion, plainVersion } = build.DESIGN;
  return landingHead(site) + `</script>
    <script type="module" id="tour" data-module="/tour.js?v=${tourVersion}" data-plain="/plain.js?v=${plainVersion}" src="/start.js?v=${startVersion}"></script>
    <script>
      // Discover the selected module alongside start.js, without evaluating
      // the page until its links exist. Data Saver waits for a gesture.
      {
        const tour = document.getElementById("tour"), c = navigator.connection;
        const smallCPU = navigator.hardwareConcurrency <= 4 || !navigator.hardwareConcurrency;
        const smallMemory = navigator.deviceMemory <= 4 || !navigator.deviceMemory;
        const plain = location.hash !== "#first" && (
          c?.saveData || /2g|3g/.test(c?.effectiveType) || navigator.deviceMemory <= 2 ||
          navigator.hardwareConcurrency <= 2 ||
          (smallCPU && smallMemory && matchMedia("(pointer:coarse)").matches) ||
          matchMedia("(prefers-reduced-motion:reduce)").matches
        );
        tour.dataset.selected = plain ? tour.dataset.plain : tour.dataset.module;
        tour.input = new AbortController();
        for (const type of ["pointerdown", "keydown", "scroll"]) {
          addEventListener(type, () => { tour.dataset.engaged = "1"; tour.input.abort(); },
            { passive: true, signal: tour.input.signal });
        }
        if (!c?.saveData || location.hash) {
          const link = document.createElement("link");
          link.rel = "modulepreload";
          link.href = tour.dataset.selected;
          document.head.append(link);
        }
      }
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
  </body></html>`;
}

export function stylePage(page, path) {
  if (!build.DESIGN) return page;
  const { directory, pages, pagesJsVersion, pagesClient } = build.DESIGN;
  const tools = path === "/tools";
  const preload = tools && build.DESIGN.infoVersion
    ? `<link rel="modulepreload" href="/info.js?v=${build.DESIGN.infoVersion}">` : "";
  const scriptTag = !tools && build.DESIGN.infoVersion
    ? `<script type="module" src="/info.js?v=${build.DESIGN.infoVersion}"></script>`
    : pagesJsVersion
    ? `<script type="module" src="/pages.js?v=${pagesJsVersion}"></script>`
    : `<script type="module">${pagesClient}</script>`;
  return page
    .replace("</head>", () => `${preload}<style>${tools ? directory : pages}</style></head>`)
    .replace("</body>", () => `${scriptTag}</body>`);
}
