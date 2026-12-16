import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { test, expect } from "./fixture.mjs";
import { HOSTED_MCP_URL, CLAUDE_CONNECTORS_URL, CHATGPT_PLUGINS_URL, CLI_COMMANDS } from "../../src/connectors.js";

test.use({ reducedMotion: "reduce" });

// These checks exercise the actual panel and setup controls, without running inference.
test.beforeEach(async ({ page }) => {
  await page.route(/https:\/\/(models\.tooldrawer\.app|huggingface\.co)\//, route => route.abort());
});

test("@site @desktop In Chat places an editable speech example beside the introduction", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const chat = page.locator('.chat[data-tool="voice"]');
  await expect(chat).toBeInViewport();
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveAccessibleName("Free AI tools, right in your chat.");
  const heading = await title.boundingBox();
  expect((await chat.boundingBox()).x).toBeGreaterThanOrEqual(heading.x + heading.width);
  const panel = chat.frameLocator("iframe");
  await expect(panel.locator("#v-playBtn")).toBeEnabled();
  await expect(panel.locator("#v-reader")).toHaveText(/\S+/);
  await expect(page.locator("#composer, #dock, #cPick")).toHaveCount(0);
  const script = "My synthetic script for the green train.";
  await panel.locator("#v-reader").click();
  await panel.locator("#v-editor").fill(script);
  await expect(panel.locator("#v-editor")).toHaveValue(script);
});

test("@site @desktop dropping a file on the chat opens its contents in the chat", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const target = page.locator(".chat-top .bubble");
  const script = "The first train leaves at sunrise.";
  await target.evaluate((el, text) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], "train.txt", { type: "text/plain" }));
    for (const type of ["dragover", "drop"]) {
      el.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
    }
  }, script);
  const chat = page.locator('.chat[data-tool="voice"]');
  await expect(chat.locator(".you .file")).toContainText("train.txt");
  await expect(chat.frameLocator("iframe").locator("#v-reader")).toHaveText(script);
  await expect(page.locator("#dropNote")).toBeEmpty();
});

test("@site @mobile reduced motion keeps chat examples and setup usable on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  const voice = page.locator('.chat[data-tool="voice"]');
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveAccessibleName("Free AI tools, right in your chat.");
  const heading = await title.boundingBox();
  expect((await voice.boundingBox()).y).toBeGreaterThanOrEqual(heading.y + heading.height);
  for (const tool of ["voice", "transcribe"]) {
    const chat = page.locator('.chat[data-tool="' + tool + '"]');
    await chat.scrollIntoViewIfNeeded();
    const frame = chat.locator("iframe");
    await expect(frame).toHaveCSS("opacity", "1");
    await expect(frame.contentFrame().locator('main[data-panel="' + tool + '"]')).toBeVisible();
    await expect(chat.locator("canvas.poof")).toHaveCount(0);
    const box = await frame.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(361);
  }
  await page.locator("header.top").getByRole("link", { name: "Add to your AI" }).click();
  await expect(page.locator("#add")).toBeInViewport();
  await expect(page.getByRole("link", { name: "Add to ChatGPT", exact: true })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(361);
});

test("@site @motion the prompt arrives in the chat without a typing step", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/#add");
  const chat = page.locator('.chat[data-tool="transcribe"]');
  await expect(page.locator("#composer, #dock")).toHaveCount(0);
  await expect(page.locator("#cTxt, #cWave, #cSend")).toHaveCount(0);
  await chat.locator(".bubble").scrollIntoViewIfNeeded();
  await expect(chat.locator(".ex.s1 .bubble")).toHaveText("What did they say?");
  await expect(chat.locator(".you")).toHaveCSS("opacity", "1");
  await expect(chat.locator(".frame.live")).toBeVisible();
});

test("@site @connect setup shows both dot logos and responds to pointer and keyboard", async ({ page }) => {
  await page.goto("/#add");
  const guide = page.locator("td-add-to-ai");
  const scene = () => guide.evaluate(el => el.hero.labels.map(label => label.text));
  await expect.poll(scene).toEqual(["ChatGPT", "Claude"]);
  const names = ["ChatGPT", "Claude", "Grok Build", "VS Code"];
  for (const name of names) {
    await guide.getByRole("link", { name: "Add to " + name }).hover();
    await expect.poll(scene).toEqual([name]);
  }
  await guide.getByRole("heading").hover();
  await expect.poll(scene).toEqual(["ChatGPT", "Claude"]);
  await guide.getByRole("link", { name: "Add to ChatGPT" }).focus();
  for (const name of names) {
    await expect.poll(scene).toEqual([name]);
    await page.keyboard.press("Tab");
  }
  await guide.getByRole("button", { name: "Copy URL" }).focus();
  await expect.poll(scene).toEqual(["ChatGPT", "Claude"]);
});

test("@site @motion desktop hover paints the editor logos on the setup canvas", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/#add");
  const guide = page.locator("td-add-to-ai");
  const canvas = guide.locator("canvas");
  // Sample the logo area, excluding the gold connector and ToolDrawer mark.
  // Count solid pixels so the glow and antialiasing don't determine the result.
  const colors = () => canvas.evaluate(el => {
    const { data } = el.getContext("2d").getImageData(0, 0, Math.floor(el.width / 2), el.height);
    let blue = 0, white = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 180) continue;
      if (data[i + 2] - data[i] > 90) blue++;
      if (data[i] > 150 && Math.abs(data[i + 2] - data[i]) < 15) white++;
    }
    return { blue, white };
  });
  await guide.getByRole("link", { name: "Add to VS Code" }).hover();
  await expect.poll(async () => (await colors()).blue).toBeGreaterThan(500);
  await guide.getByRole("link", { name: "Add to Grok Build" }).hover();
  await expect.poll(async () => (await colors()).blue).toBeLessThan(50);
  await expect.poll(async () => (await colors()).white).toBeGreaterThan(500);
});

for (const width of [390, 1440]) {
  test(`@site setup and FAQ lead directly to the footer at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#add");
    const faq = page.locator("#faq");
    await faq.locator("summary").last().click();
    await expect(faq.locator("details").last().locator("p")).toBeVisible();
    await page.locator("footer.foot").scrollIntoViewIfNeeded();
    await expect(page.locator("main blockquote, .founder")).toHaveCount(0);
    const gap = await page.evaluate(() => document.querySelector("footer.foot").getBoundingClientRect().top -
      document.querySelector("#faq .qa").getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(width < 640 ? 120 : 160);
  });
}

test("@site @motion footer draws the wordmark and responds to a tap and keyboard", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/#footer");
  const footer = page.locator("#peg");
  await expect(footer).toBeInViewport();
  const gold = () => footer.locator("canvas").evaluate(canvas => {
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 160 && data[i] - data[i + 2] > 80) count++;
    }
    return count;
  });
  await expect.poll(gold).toBeGreaterThan(5);
  await footer.tap();
  await expect.poll(gold, { intervals: [50] }).toBeGreaterThan(250);
  await expect.poll(gold).toBeLessThan(150);
  await footer.press("Enter");
  await expect.poll(gold, { intervals: [50] }).toBeGreaterThan(250);
  await page.getByRole("link", { name: "Back to top" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeInViewport();
});

test("@site @connect direct setup links and terminal commands use the hosted connector", async ({ page, context }) => {
  await context.route(CHATGPT_PLUGINS_URL, route => route.fulfill({ body: "Mock ChatGPT" }));
  await page.goto("/#add-claude");
  const guide = page.locator("td-add-to-ai");
  const link = name => guide.getByRole("link", { name: "Add to " + name, exact: true });
  await expect(link("Claude")).toBeInViewport();
  await expect(link("Claude")).toHaveAttribute("href", CLAUDE_CONNECTORS_URL);
  await expect(link("ChatGPT")).toHaveAttribute("href", CHATGPT_PLUGINS_URL);
  const cursor = new URL(await link("Grok Build").getAttribute("href"));
  expect(cursor.protocol).toBe("cursor:");
  expect(JSON.parse(Buffer.from(cursor.searchParams.get("config"), "base64"))).toEqual({type:"http",url:HOSTED_MCP_URL});
  const vs = await link("VS Code").getAttribute("href");
  expect(vs).toMatch(/^vscode:mcp\/install\?/);
  expect(JSON.parse(decodeURIComponent(vs.split("?")[1]))).toEqual({name:"tooldrawer",type:"http",url:HOSTED_MCP_URL});
  const popup = page.waitForEvent("popup");
  await link("ChatGPT").click();
  const host = await popup;
  await expect(host).toHaveURL(CHATGPT_PLUGINS_URL);
  await host.close();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(HOSTED_MCP_URL);
  await page.evaluate(() => window.copied = "");
  await guide.getByRole("button", { name: "Copy URL", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(HOSTED_MCP_URL);
  await expect(guide.locator("details")).not.toHaveAttribute("open", "");
  await guide.locator("summary").press("Enter");
  for (const {name,cmd} of CLI_COMMANDS) {
    await guide.getByRole("button", {name:"Copy " + name + " command"}).click();
    await expect.poll(() => page.evaluate(() => window.copied)).toBe(cmd);
  }
});

test("@site @connect the last panel leads directly into setup and denied clipboard selects the URL", async ({ page }) => {
  await page.goto("/#add-code");
  const guide = page.locator("td-add-to-ai");
  await expect(guide.locator("#codex")).toBeVisible();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error("Denied"); };
    document.queryCommandSupported = () => false;
  });
  await guide.getByRole("button", { name: "Copy URL" }).click();
  await expect(guide.getByRole("status")).toContainText("selected");
  await expect.poll(() => page.evaluate(() => window.getSelection().toString())).toBe(HOSTED_MCP_URL);
  await expect(page.locator(".compose-note, .end-pad, .chat-end")).toHaveCount(0);
  const gap = await page.evaluate(() => document.querySelector("td-add-to-ai").getBoundingClientRect().top -
    document.querySelector(".last .frame").getBoundingClientRect().bottom);
  expect(gap).toBeLessThan(230);
});

for (const variant of ["default", "drift", "cascade"]) {
  test(`@site @motion Tumble ${variant} lands on the header and supports replay and skip`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(variant === "default" ? "/" : "/?opening=" + variant, { waitUntil: "domcontentloaded" });
    const opening = page.locator("body > svg.td-opening");
    const brand = page.locator("button.brand");
    await expect(opening).toBeVisible();

    const wordmark = brand.locator(":scope > svg.td-wordmark");
    await expect(wordmark).toHaveCSS("visibility", "hidden");
    const icons = opening.locator("[data-tool]");
    await expect(icons).toHaveCount(9);
    expect(await icons.evaluateAll(nodes => nodes.map(node => node.dataset.tool).sort())).toEqual([
      "clean-audio", "clip", "cutout", "redact", "spreadsheet", "transcribe", "upscale", "voice", "youtube",
    ]);

    // The animation and live page refer to the same monochrome symbols.
    expect(await icons.evaluateAll(nodes => nodes.every(node => {
      const id = "tool-" + node.dataset.tool;
      const symbol = document.getElementById(id);
      return node.getAttribute("href") === "#" + id && symbol?.getAttribute("stroke") === "currentColor" &&
        symbol.children.length && !symbol.querySelector('[fill^="#"],[stroke^="#"]') && node.getBBox().width > 0;
    }))).toBe(true);
    await expect(opening.locator("#td-pull")).toHaveAttribute("fill", "#f3c443");
    await expect(opening.locator('path[fill="#ffda65"]').first()).toBeVisible();
    await expect(opening).toHaveCount(0, { timeout: 7000 });
    await expect(wordmark).toBeVisible();
    await expect(wordmark).toBeInViewport();
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-opening", "done");
    await expect(opening).toHaveCount(0);
    await brand.click();
    await expect(opening).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(opening).toHaveCount(0, { timeout: 1000 });
    await expect(wordmark).toBeVisible();
    await page.reload();
    await brand.click();
    await expect(opening).toBeVisible();
    await page.mouse.click(75, 280);
    await expect(opening).toHaveCount(0, { timeout: 1000 });
    await expect(wordmark).toBeVisible();
  });
}

test("@site @mobile scrolling through all five chat panels leaves inference idle until a sample tap", async ({ page }) => {
  const transfers = [];
  page.on("request", req => {
    if (req.method() === "GET" && /^(models\.tooldrawer\.app|huggingface\.co)$/.test(new URL(req.url()).hostname))
      transfers.push(req.url());
  });
  await page.goto("/");
  await expect(page.locator("svg.td-opening")).toHaveCount(0);
  await expect(page.locator(".chat.moment")).toHaveCount(5);
  for (const tool of ["voice", "transcribe", "clean-audio", "cutout", "upscale"]) {
    const chat = page.locator('.chat[data-tool="' + tool + '"]');
    await chat.locator(".bubble").scrollIntoViewIfNeeded();
    await expect(chat.locator("iframe")).toHaveCSS("opacity", "1");
    await expect(chat.frameLocator("iframe").locator("main[data-panel=" + tool + "]")).toBeVisible();
  }
  for (const name of ["Speech to Text", "Clean Audio", "Cutout", "Photo Upscaler"]) {
    await expect(page.locator('aside[aria-label="' + name + '"]')).toHaveCount(1);
  }
  expect(transfers).toEqual([]);

  // Capture the real handoff before the panel starts its expensive inference job.
  const upscale = page.locator('.chat[data-tool="upscale"]');
  const input = upscale.frameLocator("iframe").locator('main[data-panel="upscale"] input[type=file]').first();
  await input.evaluate(el => {
    for (const event of ["input", "change"]) {
      window.addEventListener(event, e => {
        if (e.target !== el) return;
        e.stopImmediatePropagation();
        if (event === "change") window.sampleFile = el.files[0];
      }, { capture: true });
    }
  });
  await upscale.getByRole("button", { name: /Try sample/i }).tap();
  const expected = createHash("sha256").update(await readFile("public/examples/butterfly.png")).digest("hex");
  await expect.poll(() => input.evaluate(async () => {
    if (!window.sampleFile) return null;
    const hash = await crypto.subtle.digest("SHA-256", await window.sampleFile.arrayBuffer());
    return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  })).toBe(expected);
});

test("@site @motion Tumble and tool search share monochrome artwork and reversible frames", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?review=tumble");
  const scrub = page.getByRole("slider", { name: "Opening frame" });
  await scrub.fill("70");
  const icons = page.locator("svg.td-opening use[data-tool]");
  await expect(icons).toHaveCount(9);
  const pose = () => icons.evaluateAll(nodes => nodes.map(n => [n.dataset.tool, n.getBoundingClientRect().toJSON()]));
  const before = await pose();
  await scrub.fill("160");
  await scrub.fill("70");
  expect(await pose()).toEqual(before);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Search tools" }).click();
  const results = page.locator("#results a");
  await expect(results).toHaveCount(44);
  expect(await results.evaluateAll(links => links.every(link => {
    const id = "tool-" + link.pathname.slice(1);
    const symbol = document.getElementById(id);
    return link.querySelector("use")?.getAttribute("href") === "#" + id &&
      symbol?.getAttribute("stroke") === "currentColor" && !symbol.querySelector('[stroke^="#"],[fill^="#"]');
  }))).toBe(true);
});

test("@site @mobile one tap on Play starts speech directly from the chat editor", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const frame = page.locator('.chat[data-tool="voice"] iframe');
  await frame.evaluate(el => el.scrollIntoView({ behavior: "instant", block: "center" }));
  const voice = frame.contentFrame();
  await voice.locator("#v-reader").tap();
  const editor = voice.locator("#v-editor");
  await editor.fill("The yellow school bus stopped at the park. The children opened their umbrellas.");
  await expect(editor).toBeFocused();
  // Check that the tap actually starts a model request without downloading the weights.
  let started = false;
  await page.route("https://models.tooldrawer.app/**", async route => {
    started = true;
    await route.abort();
  });
  await voice.locator("#v-playBtn").tap();
  await expect(editor).toBeHidden();
  await expect.poll(() => started, { timeout: 5000 }).toBe(true);
});


test("@site @motion idle panel lights stop repainting after the opening", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-opening", "done");
  const chat = page.locator('.chat[data-tool="clean-audio"]');
  await chat.locator(".bubble").scrollIntoViewIfNeeded();
  const panel = chat.frameLocator("iframe").locator('main[data-panel="clean-audio"]');
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate(el => el.ownerDocument.getAnimations()
    .filter(a => a.animationName === "breathe" && a.effect.target.matches(".led") && a.playState === "running")
    .length)).toBe(0);
});
