import { test, expect } from "@playwright/test";
import { websiteApps } from "../../src/website.js";

test("@site without scripts the homepage keeps the directory and removes inactive sample controls", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.locator("#stage")).toBeHidden();
    await expect(page.getByRole("tab")).toHaveCount(0);
    const browse = page.getByRole("link", { name: "Browse all tools" });
    await expect(browse).not.toHaveAttribute("aria-haspopup", "dialog");
    await browse.click();
    await expect(page).toHaveURL(/\/tools$/);
    await expect(page.locator("a.tool")).toHaveCount(Object.keys(websiteApps).length);
  } finally {
    await context.close();
  }
});

test("@site the seven carousel previews show Image Upscaler at the web app’s scale", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await expect(page.locator(".sequence button")).toHaveCount(7);
  await page.getByRole("button", { name: "Preview Image Upscaler" }).click();
  await expect(page.locator(".image-demo small")).toHaveText("1× / 4×");
  const pair = page.locator(".picture.detail.current canvas");
  await expect.poll(() => pair.evaluateAll(nodes => nodes.map(node => node.height))).toEqual([432, 108]);
});

for (const [width, height] of [[320, 640], [390, 844], [1280, 800]]) {
  test(`@site clean homepage and setup at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await page.locator(".browse").click();
    const list = page.getByRole("dialog", { name: "Tool drawer" });
    await expect(list.locator(".dr-item")).toHaveCount(Object.keys(websiteApps).length);
    for (const [id, name] of Object.entries(websiteApps)) {
      const link = list.getByRole("button", { name, exact: true });
      await expect(link).toHaveAttribute("data-tool", id);
      await expect(link).toBeVisible();
      await expect(link.locator("img")).toHaveAttribute("src", "/art/tools/" + id + ".svg");
    }
    await page.keyboard.press("Escape");
    await expect(page.locator(".browse")).toBeFocused();
    await expect(page.locator(".sequence button")).toHaveCount(7);
    await expect(page.locator("iframe, #chat-story, .card-preview")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    const header = page.getByRole("banner");
    const source = header.getByRole("link", { name: "ToolDrawer on GitHub" });
    await expect(source).toHaveAttribute("href", "https://github.com/r3dbars/tooldrawer");
    await source.locator("img").evaluate(image => image.decode());
    const add = header.getByRole("link", { name: "Add to AI" });
    await expect(add).toBeInViewport();
    await add.click();
    await expect(page).toHaveURL(/\/#add-to-ai$/);
    await expect(page.getByRole("navigation", { name: "Add ToolDrawer" })).toBeInViewport();
    await page.reload();
    await expect(page.locator("#add-to-ai")).toBeInViewport();
    await expect(page.locator("#chat-story")).toHaveCount(0);
    await expect(header.getByRole("link", { name: "ToolDrawer home" })).toHaveAttribute("href", "/");
  });
}

test("@site video previews open the tool shown at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await expect(page.locator(".sequence [aria-current]")).toHaveCount(1);
  for (const [id, picture] of [["add-captions", ".caption-preview"], ["edit-video", ".cuts"]]) {
    const name = websiteApps[id];
    await page.getByRole("button", { name: "Preview " + name }).click();
    await expect(page.locator(picture + ".current")).toBeVisible();
    const link = page.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", new RegExp("/" + id + "$"));
    await expect(link).toBeInViewport({ ratio: 1 });
  }
});

test("@site @voice model details follow the selected voice", async ({ page }) => {
  await page.goto("/voice");
  const note = page.locator(".model-note");
  await expect(note).toContainText("Kokoro 82M");
  await expect(note.locator("a")).toHaveAttribute("href", "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX");
  await page.locator(".voices summary").click();
  await page.getByRole("radio", { name: /Luna/ }).click();
  await expect(note).toContainText("KittenTTS Nano 0.8");
  await expect(note).toContainText("28 MB");
  await expect(note.locator("a")).toHaveAttribute("href", "https://huggingface.co/KittenML/kitten-tts-nano-0.8-int8");
});

for (const width of [320, 390, 1280]) {
  test(`@site setup links point to each app at ${width}px`, async ({ page }) => {
    await page.setViewportSize({width, height: 760});
    await page.goto("/");
    await expect(page.locator("main h2")).toHaveText([
      "Add ToolDrawer to your AI", "One drawer, three ways in", "Why I built it",
    ]);
    const how = page.locator(".info").filter({ hasText: "One drawer, three ways in" });
    await expect(how).toContainText("The tools run on your device.");
    for (const [name, scene] of [["AI chat", "chat"], ["Coding agent", "agent"], ["Browser", "web"]]) {
      const tab = how.getByRole("tab", { name });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(how.locator(".scene:visible")).toHaveAttribute("data-scene", scene);
      await expect(how.locator(".output")).toContainText("clean.wav");
    }
    const note = page.locator(".founder");
    await expect(note).toContainText("Hugging Face");
    await expect(note).toContainText("Ollama");
    await expect(note).toContainText("MCP server");
    await expect(note).toContainText("the little apps I wish came with these models");
    await expect(note.locator(".byline")).toContainText("Hi, I’m Justin");
    const profiles = page.locator('main a[rel="me"]');
    await expect(profiles).toHaveCount(2);
    for (const profile of await profiles.all()) {
      const handle = (await profile.innerText()).split("@")[1];
      expect(new URL(await profile.getAttribute("href")).pathname).toBe("/" + handle);
    }
    const apps = page.getByRole("navigation", { name: "Add ToolDrawer" });
    for (const [name, hash] of [["ChatGPT", "chatgpt"], ["Claude", "claude"], ["Agents & terminal", "agents"]]) {
      const link = apps.getByRole("link", { name });
      const box = await link.boundingBox();
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
      await expect(link).toHaveText(name);
      await expect(link.locator("img,svg")).toBeVisible();
      await expect(link).toHaveAttribute("href", "/install#" + hash);
    }
  });
}

test("@site footer links land on the requested support section", async ({ page }) => {
  for (const section of ["privacy", "terms"]) {
    await page.goto("/");
    await page.locator(`footer a[href="/support#${section}"]`).click();
    await expect(page.locator("#" + section)).toBeInViewport();
  }
});

test("@site homepage anchors stay local and old chapter bookmarks open their tool", async ({ page }) => {
  await page.goto("/#drawer");
  await expect(page.getByRole("dialog", { name: "Tool drawer" })).toBeInViewport();
  await expect(page).toHaveURL(/\/#drawer$/);
  await page.goto("/#add");
  await expect(page).toHaveURL(/\/#add-to-ai$/);
  await expect(page.locator("#add-to-ai")).toBeInViewport();
  await page.goto("/#why");
  await expect(page.getByRole("heading", { name: "Why I built it" })).toBeInViewport();
  await expect(page).toHaveURL(/\/#why$/);
  await page.goto("/#m-cutout");
  await expect(page).toHaveURL(/\/cutout$/);
  await expect(page.locator('main[data-panel="cutout"]')).toBeVisible();
});

test("@site @mobile all tool rows open their own panel directly", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [id, name] of Object.entries(websiteApps)) {
    await page.goto("/");
    await page.locator(".browse").click();
    const link = page.locator("#drawerList").getByRole("button", { name, exact: true });
    await expect(link).toBeInViewport({ ratio: 1 });
    expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(48);
    await link.click();
    await expect(page.locator(`main[data-panel="${id}"]`)).toBeVisible();
  }
});

for (const id of ["transcribe", "clean-audio", "upscale", "cutout", "edit-video", "add-captions", "reframe-video"]) {
  test(`@site @${id} keeps Try a sample without a separate example`, async ({ page }) => {
    await page.goto("/" + id);
    await expect(page.getByRole("button", { name: "Try a sample" })).toBeVisible();
    await expect(page.locator(".result-example")).toHaveCount(0);
  });
}

test("@site the drawer and directory offer the same destinations", async ({ page }) => {
  await page.goto("/");
  const all = page.getByRole("link", { name: "Browse all tools" });
  await expect(all).toHaveAttribute("href", "/tools");
  await all.click();
  const paths = selector => page.locator(selector).evaluateAll(links => links.map(a => a.pathname));
  const home = await page.locator(".dr-item").evaluateAll(rows => rows.map(row => "/" + row.dataset.tool));
  await page.goto("/tools");
  expect(await paths("#tools .tool")).toEqual(home);
  await expect(page.getByRole("searchbox")).toHaveCount(0);
});

test("@site audio comparison keeps position through switches and scrubbing", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "Preview Clean Up Audio" }).click();
  const seek = page.locator(".sound input");
  await page.locator(".listen").click();
  await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(.3);
  await page.getByRole("button", { name: "Original" }).click();
  await expect(page.locator(".listen")).toHaveAccessibleName(/Pause/);
  await page.locator(".listen").click();
  await seek.press("Home");
  await seek.press("ArrowRight");
  const position = await seek.inputValue();
  expect(Number(position)).toBeCloseTo(.1);
  await page.getByRole("button", { name: "Cleaned", exact: true }).click();
  await expect(seek).toHaveValue(position);
  await expect(page.locator(".listen")).toHaveAccessibleName(/Play/);
});

for (const width of [320, 390, 1280]) {
  test(`@site shared navigation and tool headings at ${width}px`, async ({page}) => {
    await page.setViewportSize({width,height:844});
    for (const id of ["", "tools", ...Object.keys(websiteApps)]) {
      await page.goto("/" + id);
      const header = page.locator("#topbar, body > header").first();
      if (!id) await expect(header.getByText("Feedback")).toHaveCount(0);
      const feedback = page.getByRole("link", { name: "Feedback", exact: true });
      await expect(feedback).toHaveCount(1);
      await expect(page.locator(id ? "#topbar, body > header" : "footer").getByText("Feedback")).toBeVisible();
      await expect(feedback).toHaveAttribute("href","mailto:hello@tooldrawer.app?subject=ToolDrawer%20feedback");
      await expect(header.locator(".github")).toHaveAttribute("href","https://github.com/r3dbars/tooldrawer");
      await expect(header.getByText("Add to AI",{exact:true})).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      let right = 0;
      for (const control of await header.locator('a[aria-label="ToolDrawer home"],.github,.feedback-link,.add-ai,.add-btn').all()) {
        const box = await control.boundingBox();
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(right);
        right = box.x + box.width;
      }
      expect(right).toBeLessThanOrEqual(width);
      if (!websiteApps[id]) continue;
      await expect(page.locator("#toolSwitchName")).toHaveText(websiteApps[id]);
      await expect(page.locator("#toolSwitchIcon img")).toHaveAttribute("src", "/art/tools/" + id + ".svg");
      await expect(page.locator("#standaloneBar #td-actions")).toBeVisible();
      const note = page.locator(".model-note");
      await expect(note).toContainText(/MB on |Ready on this device/);
      await expect(note).not.toContainText("↗");
      await expect(note.locator("a")).toHaveCount(id === "reframe-video" ? 5 : 1);
      for (const link of await note.locator("a").all()) {
        await expect(link).toHaveAttribute("href", id === "clean-audio" ? /^https:\/\/github\.com\/shiguredo/ : /^https:\/\/huggingface\.co\//);
      }
      const sound = page.locator("#app .tool-info #sound");
      await expect(sound).toBeVisible();
      const panel = await page.locator("#tool-panels").boundingBox();
      const button = await sound.boundingBox();
      expect(button.y).toBeGreaterThanOrEqual(panel.y + panel.height);
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    }
  });
}

test("@site @keyboard homepage filters and searches without marking a current tool", async ({ page }) => {
  await page.goto("/");
  const trigger = page.locator(".browse");
  await trigger.click();
  const menu = page.locator("#drawerSheet");
  await expect(menu.locator("[aria-current], .dr-item.kb")).toHaveCount(0);
  await expect(menu.locator(".dr-cat .n")).toHaveText(["8", "3", "2", "3"]);
  await menu.locator('[data-cat="video"]').click();
  await expect(menu.locator(".dr-item")).toHaveText(["Remove Fillers & Pauses", "Add Captions", "Reframe Video"]);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  const search = menu.getByRole("searchbox");
  await expect(menu.locator('[data-cat="all"]')).toHaveAttribute("aria-pressed", "true");
  await search.fill("remove background");
  await expect(menu.locator(".dr-item").first()).toHaveText("Background Remover");
  await search.press("ArrowDown");
  await expect(menu.locator(".dr-item").nth(1)).toHaveClass(/kb/);
  await search.press("ArrowUp");
  await search.press("Enter");
  await expect(page).toHaveURL("/cutout");
  await page.locator("#toolSwitch").click();
  await expect(menu.locator('[aria-current="true"]')).toHaveText("Background Remover");
});
