import { test, expect, download, wav } from "./fixture.mjs";
import { verifyClip } from "./verify-clip.mjs";
import { capture } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/observability.js";
import { CHATGPT_PLUGINS_URL, CLAUDE_CONNECTORS_URL, HOSTED_MCP_URL } from "../../src/connectors.js";

async function open(page, path, width = 1280) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width, height: 860 });
  const events = await capture(page);
  await page.goto("/support#usage");
  await page.locator("#usage-choice").check();
  await page.goto(path);
  return async (...ids) => {
    await expect.poll(() => ids.filter(id => !events.some(e =>
      e.event === "control" && e.surface === "web" && e.action === id))).toEqual([]);
    for (const e of events) expect(validEvent(structuredClone(e)), e.action).toBe(true);
    expect(JSON.stringify(events)).not.toMatch(/synthetic-cedar|harbor-notes|ferry horn|remove background|https?:\/\//i);
  };
}

// Keep mail, custom protocols and off-site links on this page. Check the
// actual destination and let the trusted click reach the reporting listener.
async function link(page, id, href) {
  const a = page.locator('[data-td-control="' + id + '"]:visible').first();
  await expect(a).toHaveAttribute("href", href);
  await a.evaluate(el => el.addEventListener("click", e => e.preventDefault(), { once: true }));
  await a.click();
}

test("@e2e website: sample page links, device details and setup", async ({ page }) => {
  const reported = await open(page, "/?atelier=1&walk=0");
  await page.locator('[popovertarget="device"]').click();
  await expect(page.locator("#device")).toBeVisible();
  await page.keyboard.press("Escape");
  const links = {nav_tour:"/?tour=1", nav_email:/^mailto:/, all_tools:"/tools", chat_demo:"/compare-apps",
    footer_pro:"/pro", footer_install:"/install", footer_contact:/^mailto:/, footer_terms:"/terms"};
  for (const [id, href] of Object.entries(links)) await link(page, "atelier." + id, href);
  await page.locator('[data-td-control="atelier.add_hero"]').click();
  await expect(page.locator("#addModal")).toBeVisible();
  await reported("atelier.device_info", "atelier.add_hero", ...Object.keys(links).map(k => "atelier." + k));
});

test("@e2e website: narrow menu, chapter navigation and footer", async ({ page }) => {
  const reported = await open(page, "/", 390);
  await page.locator(".menu-btn").click();
  await expect(page.locator("#nav")).toBeVisible();
  await link(page, "atelier.nav_privacy", "/privacy");
  await page.locator('#pips a[data-k="5"]').tap();
  await expect(page.locator('.moment[data-tool="drawer"]')).toHaveClass(/\bon\b/);
  await page.locator('#pips a[data-k="2"]').tap();
  await expect(page.locator('.moment[data-tool="clean-audio"]')).toHaveClass(/\bon\b/);
  await link(page, "atelier.footer_compare", "/compare-apps");
  await page.locator(".peg-hint").click();
  // Keep the homepage alive until the click report reaches the local collector.
  await page.route("**/tools", async route => {
    await reported("atelier.menu", "atelier.nav_privacy", "atelier.nav_tools", "atelier.pip",
      "atelier.footer_compare", "atelier.footer_wave");
    await route.continue();
  }, { times: 1 });
  await page.locator(".menu-btn").click();
  await page.locator('[data-td-control="atelier.nav_tools"]').click();
  await expect(page).toHaveURL(/\/tools$/);
  await expect(page.getByRole("searchbox")).toBeVisible();
});

test("@e2e website: browse from a search and carry the filter privately", async ({ page }) => {
  const reported = await open(page, "/#find");
  await page.locator("#find input").fill("remove background");
  // Hold the next document until the previous one has flushed its batch.
  await page.route("**/tools", async route => {
    await reported("atelier.search_link", "atelier.search_browse", "library.browse_tools");
    await route.continue();
  });
  await page.locator("#find .browse").click();
  await expect(page).toHaveURL(/\/tools$/);
  await expect(page.getByRole("searchbox")).toHaveValue("remove background");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("td:find"))).toBeNull();
});

test("@e2e website: featured tools and rail follow the current chapter", async ({ page }) => {
  const reported = await open(page, "/");
  const card = page.locator(".tool-shortcuts a[data-tool-card]").first();
  await expect(card).toHaveAttribute("href", "/" + await card.getAttribute("data-tool"));
  await card.evaluate(el => el.addEventListener("click", e => e.preventDefault(), { once: true }));
  await card.click();
  const stop = page.locator('#rail .stop[data-k="1"] a.st');
  await stop.click();
  await expect(stop).toHaveAttribute("aria-current", "step");
  await link(page, "atelier.rail_open_tool", "/transcribe");
  await reported("atelier.rail_stop", "atelier.rail_open_tool", "atelier.featured_tool");
});

test("@e2e website: composer routes a request and opens a text file in the reader", async ({ page }) => {
  const reported = await open(page, "/#drawer");
  await expect(page.locator("#composer")).toHaveClass(/\bopen\b/);
  const ask = "transcribe this YouTube video";
  await page.locator("#cIn").fill(ask);
  await page.locator("#cIn").press("Enter");
  await expect(page.locator('.moment.opened[data-tool="youtube"] .bubble')).toHaveText(ask);
  const script = "The ferry horn sounded twice before noon.";
  await page.locator("#cFile").setInputFiles({ name: "harbor-notes.txt", mimeType: "text/plain", buffer: Buffer.from(script) });
  await expect(page.frameLocator('.moment.opened[data-tool="voice"] iframe').locator("#v-reader")).toHaveText(script);
  await reported("atelier.composer_edit", "atelier.composer_send", "atelier.composer_file");
});

test("@e2e website: setup links and recovering the URL when copy is blocked", async ({ page }) => {
  const reported = await open(page, "/voice");
  await page.locator(".topbar [data-open-add]").first().click();
  const modal = page.locator("#addModal");
  for (const [host, url] of [["claude", CLAUDE_CONNECTORS_URL], ["chatgpt", CHATGPT_PLUGINS_URL]]) {
    await modal.locator('[data-host="' + host + '"]').click();
    await link(page, "extras.add_open_" + host, url);
  }
  await modal.locator(".advanced summary").click();
  await link(page, "extras.add_install", "/install");
  await link(page, "extras.add_app_lmstudio", /^lmstudio:/);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException("", "NotAllowedError"); };
    document.execCommand = () => false;
  });
  await modal.locator('[data-copy="mcp"]').click();
  await expect(modal.getByText(/Copy blocked/)).toBeVisible();
  expect(await page.evaluate(() => getSelection().toString())).toBe(HOSTED_MCP_URL);
  await reported("extras.add_open_claude", "extras.add_open_chatgpt", "extras.add_install",
    "extras.add_app_lmstudio", "extras.add_copy_blocked");
});

test("@e2e website: classic previews, search reset and setup back to the drawer", async ({ page }) => {
  const reported = await open(page, "/?classic=1#drawer");
  await page.locator("#preview-voice [data-clip]").first().click();
  await expect.poll(() => page.evaluate(() => player.currentTime)).toBeGreaterThan(0);
  await page.locator("#preview-cutout input").press("End");
  await expect(page.locator("#preview-cutout input")).toHaveAttribute("aria-valuetext", "100% original");
  await page.locator("#liveGroup .zoom").click();
  await expect(page.locator("#liveGroup [data-zoom]")).toBeVisible();
  await page.locator('.catalog-links a[href="#drawer"]').click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  const search = page.locator("#toolSearch");
  await expect(search).toBeFocused();
  await search.fill("remove background");
  await expect(page.locator("#liveGroup a:visible").first()).toHaveAttribute("href", "/cutout");
  await page.locator("#clearSearch").click();
  await search.fill("qzxvkj plover");
  await page.locator("#resetSearch").click();
  await expect(search).toHaveValue("");
  await page.locator(".home-mark").click();
  await page.locator(".drawer-art button").first().click();
  const add = page.getByRole("link", { name: "Add to your AI" });
  await add.click();
  await page.locator('[data-setup="chatgpt"]').click();
  await page.locator(".choose-again").click();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  await add.click();
  await page.locator('[data-setup="chatgpt"]').click();
  await page.locator(".setup-help:visible summary").click();
  await page.locator("[data-web-drawer]:visible").click();
  await expect(search).toBeFocused();
  await reported("library.preview_play", "library.preview_compare", "library.preview_zoom", "home.tools_menu",
    "home.search_shortcut", "home.search_clear", "home.search_reset", "extras.home_mark", "extras.drawer_play",
    "home.setup_back", "home.setup_close", "home.setup_web_drawer");
});

test("@e2e website: classic tour opens scripts, tools and help, then resets", async ({ page }) => {
  const reported = await open(page, "/?classic=1&tour=1");
  await page.locator(".bridge").click();
  await link(page, "home.try_edit_audio", "/edit-audio");
  const examples = {"hide-address":"redact", narrate:"voice", lemon:"cutout", receipts:"spreadsheet"};
  for (const [id, tool] of Object.entries(examples)) {
    await page.locator('.previews [aria-controls="' + id + '"]').click();
    await link(page, "home.try_" + tool, "/" + tool);
    if (id === "narrate") {
      for (const close of [() => page.locator("#script .close").click(), () => page.mouse.click(4, 4)]) {
        await page.locator("#narrate .file").click();
        await expect(page.locator("#script")).toContainText("When life gives you lemons");
        await close();
        await expect(page.locator("#script")).toBeHidden();
      }
    }
  }
  await page.locator(".all-examples").click();
  await page.locator(".story-links [data-how]").click();
  await expect(page.locator("#how")).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(page.locator("#how")).toBeHidden();
  await page.locator(".restart").click();
  await expect(page.locator(".bridge")).not.toHaveClass(/\bon\b/);
  await reported("home.try_edit_audio", ...Object.values(examples).map(tool => "home.try_" + tool),
    "home.examples_all", "home.how_open", "home.how_dismiss", "home.demo_restart",
    "home.demo_script", "home.demo_script_close", "home.demo_script_dismiss");
});

for (const [exit, ids] of [[".skip", ["extras.tour_skip"]], ["Escape", ["extras.tour_escape"]],
  [".explore", ["extras.tour_to_drawer", "home.tour_explore"]]]) {
  test("@e2e website: leave the classic tour via " + exit, async ({ page }) => {
    const reported = await open(page, "/?classic=1");
    await page.locator(".tour").click();
    await expect(page.locator("#story")).toBeVisible();
    if (exit === "Escape") await page.keyboard.press(exit);
    else await page.locator(exit).click();
    await expect(page.locator("#toolSearch")).toBeVisible();
    await reported("extras.tour_link", ...ids);
  });
}

test("@e2e website: scroll into the tour without pressing Connect", async ({ page }) => {
  const reported = await open(page, "/?classic=1&tour=1");
  await page.mouse.wheel(0, 2400);
  await expect(page.locator(".bridge")).toHaveClass(/\bon\b/);
  await reported("home.story_connected", "home.story_moment");
});

test("@e2e website: swipe from the voice example to transcription", async ({ page }) => {
  const reported = await open(page, "/?atelier=1&walk=0#show-voice", 390);
  const canvas = page.locator("#demo .art canvas").first();
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  const touch = await page.context().newCDPSession(page);
  const point = dx => [{ x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 }];
  for (const [type, touchPoints] of [["touchStart", point(60)], ["touchMove", point(-60)], ["touchEnd", []]])
    await touch.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch.detach();
  await expect(page.locator("#position")).toHaveText("2 / 5");
  await reported("atelier.sample_swipe");
});

test("@e2e website: a failed inline demo still offers the right tool", async ({ page }) => {
  await page.route(/\/live-api\/panel\?tool=voice/, route => route.fulfill({ status: 503, body: "" }));
  const reported = await open(page, "/");
  await page.locator('#rail .stop[data-k="0"] a.st').click();
  await expect(page.locator('.moment[data-tool="voice"] .frame')).toHaveClass(/failed/);
  await link(page, "atelier.frame_open_tool", "/voice");
  await reported("atelier.frame_open_tool");
});

test("@e2e website: the sample cuts the repeated phrase from the recording and saves the preview", async ({ page }) => {
  const reported = await open(page, "/?tour=1");
  await page.locator(".bridge").click();
  const panel = page.locator("#audio-sample");
  const track = panel.locator("audio");
  const cut = panel.locator(".cut-phrase");
  const save = panel.locator(".sample-save");
  await expect(cut).toBeInViewport();
  const audio = async () => Buffer.from(await track.evaluate(async a => {
    const bytes = await (await fetch(a.src)).arrayBuffer();
    return Array.from(new Uint8Array(bytes));
  }));
  await expect(track).toHaveAttribute("src", /^blob:/);
  const original = await audio();
  await cut.press("Enter");
  await expect(cut).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", {name:"Play edit"}).click();
  await expect.poll(() => track.evaluate(a => a.currentTime)).toBeGreaterThan(0);
  const edited = await download(page, save, /edited-clip\.wav$/);
  expect(edited.equals(await audio())).toBe(true);
  verifyClip(original, edited);
  await panel.getByRole("button", { name: "Undo cut" }).click();
  await expect(cut).toBeFocused();
  await expect(save).not.toHaveAttribute("href");
  await expect(track).toHaveJSProperty("paused", true);
  await reported("home.clip_cut", "home.clip_play", "home.clip_save", "home.clip_undo");
});

test("@e2e website: reject a document drop, then hand a recording to Speech to Text", async ({ page }) => {
  const reported = await open(page, "/?classic=1");
  await page.route("**/transcribe", async route => {
    await reported("home.drop_audio");
    await route.continue();
  });
  const drop = audio => page.evaluate(async audio => {
    const dataTransfer = new DataTransfer();
    const bytes = audio ? await (await fetch("/examples/jfk.wav")).blob() : "synthetic-cedar";
    dataTransfer.items.add(new File([bytes], audio ? "sample.wav" : "sample.txt", { type: audio ? "audio/wav" : "text/plain" }));
    document.body.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles:true, cancelable:true }));
  }, audio);
  await drop(false);
  await expect(page.getByText(/That one is not audio/)).toBeVisible();
  await reported("home.drop_not_audio");
  await drop(true);
  await expect(page.locator("#tx-output")).toContainText(/my fellow americans.*your country/is, { timeout: 120000 });
});

test("@e2e website: recover from an unreadable paste by dropping a photo and saving its cutout", async ({ page }) => {
  const reported = await open(page, "/cutout");
  const studio = page.locator("main:visible .studio");
  await expect(studio.locator(".pick")).toBeVisible();
  await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["broken"], "synthetic-cedar.png", {type:"image/png"}));
    document.body.dispatchEvent(new ClipboardEvent("paste", {clipboardData, bubbles:true, cancelable:true}));
  });
  await expect(studio.getByRole("status")).toContainText("Could not open this photo");
  await page.evaluate(async () => {
    const dataTransfer = new DataTransfer();
    const image = await (await fetch("/art/drawer.webp")).blob();
    dataTransfer.items.add(new File([image], "synthetic-cedar.webp", {type:"image/webp"}));
    document.body.dispatchEvent(new DragEvent("drop", {dataTransfer, bubbles:true, cancelable:true}));
  });
  const save = studio.getByRole("button", { name:"Save transparent PNG" });
  await expect(save).toBeEnabled({ timeout:120000 });
  const png = await download(page, save, /cutout\.png$/);
  expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(png[25]).toBe(6);
  await reported("app.page_paste", "app.page_drop");
});

test("@e2e website: mark the repeated line in the audio example and save a shorter WAV", async ({ page }) => {
  const reported = await open(page, "/edit-audio");
  const panel = page.locator('main[data-panel="edit-audio"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  const mark = panel.getByRole("button", { name: "Mark repeats" });
  await expect(mark).toBeVisible({timeout:120000});
  await mark.click();
  const original = panel.locator('audio[aria-label="Original recording"]');
  await panel.getByRole("button", { name: "Preview edit", exact: true }).click();
  const bytes = await download(page, panel.getByRole("button", { name: "Save WAV", exact: true }), /edit-audio\.wav$/);
  const removed = await original.evaluate(a => a.duration) - wav(bytes);
  expect(removed).toBeGreaterThan(0.5);
  expect(removed).toBeLessThan(2);
  await reported("studio.mark_repeats");
});

test("@e2e website: select the second take with fixture detector scores and reopen its timing", async ({ page }) => {
  // Supply only the two thumbs-up scores. The video, seeking, range calculation,
  // picker and export use the shipped tool. This does not grade the detector.
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage;
    let index = 0;
    Worker.prototype.postMessage = function (msg, ...args) {
      if (msg?.id !== "takes" || !msg.image) return send.call(this, msg, ...args);
      msg.image.close();
      const result = [3, 9].includes(index++) ? 1 : 0;
      queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", { data: { result } })));
    };
  });
  const reported = await open(page, "/takes");
  const panel = page.locator('main[data-panel="takes"]');
  await panel.getByRole("button", { name: "Try a sample", exact: true }).click();
  const pick = panel.getByRole("combobox", { name: "Take" });
  await expect(pick).toBeVisible({timeout:60000});
  await pick.selectOption({ index: 1 });
  const timing = await download(page, panel.getByRole("button", { name: "Save timing TXT" }), /\.txt$/);
  expect(timing.toString()).toBe("Start: 1 s\nEnd: 2.25 s\n");
  await reported("vision.takes_pick");
});
