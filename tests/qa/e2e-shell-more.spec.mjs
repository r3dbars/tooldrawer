import { test, expect, download } from "./fixture.mjs";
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
