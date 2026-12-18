import { test, expect, download, wav } from "./fixture.mjs";
import { workflows } from "../../src/tools/workflow-list.js";
import { createHash } from "node:crypto";

test("@feedback group only the selected CSV column and retain original row numbers", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 });
  await page.goto("/feedback");
  const panel = page.locator('[data-panel="feedback"]');
  const file = panel.locator('input[type="file"]');
  await expect(file).toHaveAttribute("accept", /\.csv/);
  const replies = ["Late, again", "", "The delivery took a week.", "It never arrived.", "Prices went up.",
    "Too expensive.", "The price is too high.", "Delivery was slow.", "Ordered twice.", "Higher fees."];
  const csv = ["Name,Feedback,Empty", ...replies.map(reply => 'PrivateName,"' + reply + '",')].join("\r\n");
  await file.setInputFiles({ name: "Survey.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  const column = panel.getByRole("combobox", { name: "Response column" });
  await expect(column).toHaveValue("1");
  const group = panel.getByRole("button", { name: "Group responses" });
  await column.selectOption("2");
  await expect(group).toBeDisabled();
  await column.selectOption("1");
  await group.click();
  const preview = panel.getByRole("textbox", { name: "Review result" });
  await expect(preview).toHaveValue(/Row 4 · The delivery took a week/, { timeout: 120_000 });
  const box = panel.getByRole("checkbox", { name: /Row 2 · Late, again/ });
  await expect(box).toBeHidden();
  await panel.locator(".wf-quotes").filter({ hasText: "Late, again" }).locator("summary").click();
  await box.uncheck();
  const report = await download(page, panel.getByRole("button", { name: "Save TXT" }), /txt$/);
  expect(report.toString()).not.toMatch(/PrivateName|Late, again|Row 3 ·/);
  expect(report.toString()).toContain("Row 11 · Higher fees.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("@translate-subtitles a cached translation runs again with the model host unreachable", async ({ page }) => {
  // Transformers 4.3 checks files at the main revision before loading a pinned
  // one. Those checks must come from the cache, so a second run needs no host.
  const translate = async () => {
    await page.goto("/translate-subtitles");
    const panel = page.locator('[data-panel="translate-subtitles"]');
    await panel.getByText("Try a sample", { exact: true }).click();
    await expect(panel.locator("progress")).toBeHidden({ timeout: 160000 });
    expect(await panel.locator(".readout .note").textContent()).toBe("");
    const srt = await download(page, panel.getByRole("button", { name: "Save SRT", exact: true }).first(), /srt$/);
    return srt.toString();
  };
  expect(await translate()).toMatch(/00:00:02,500[\s\S]+(morning|hello|thank)/i);
  const blocked = [];
  await page.context().route(/^https:\/\/(huggingface\.co|hf\.co|[^/]*\.hf\.co)\//, route => {
    blocked.push(route.request().url());
    return route.abort("internetdisconnected");
  });
  expect(await translate()).toMatch(/00:00:02,500[\s\S]+(morning|hello|thank)/i);
  expect(blocked).toEqual([]);
});

for (const tool of workflows)
  test("workflow " + tool.id, { tag: tool.id === "edit-audio" ? ["@lab"] : [] }, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 690 });
    await page.goto(tool.path);
    const panel = page.locator('[data-panel="' + tool.id + '"]');
    await panel.getByText("Try a sample", { exact: true }).click();

    await expect(panel.locator("progress")).toBeHidden({ timeout: 160000 });
    expect(await panel.locator(".readout .note").textContent()).toBe("");
    await expect(panel.locator(".output")).not.toBeEmpty();
    const click = (label) => panel.getByRole("button", { name: label, exact: true }).click();
    const get = (label, suffix) =>
      download(page, panel.getByRole("button", { name: label, exact: true }).first(), suffix);
    const txt = async () => (await get("Save TXT", /txt$/)).toString();
    const finish = async () => {
      await expect(panel.locator("progress")).toBeHidden({ timeout: 140000 });
      expect(await panel.locator(".readout .note").textContent()).toBe("");
    };
    switch (tool.id) {
      case "find-source":
      case "find-screenshot": {
        const term = tool.id === "find-source" ? "installation" : "lemon";
        await panel.locator(".wf-input").fill(term);
        await click("Search");
        await panel.getByRole("checkbox").first().check();
        expect((await txt()).toLowerCase()).toContain(term);
        await click("Related wording");
        await finish();
        await expect(panel.getByRole("checkbox").first()).toBeVisible();
        break;
      }
      case "private-copy":
        await panel.getByRole("checkbox").check();
        const reviewed = await txt();
        expect(reviewed.match(/\[Private \d+\]/g)?.length).toBeGreaterThanOrEqual(3);
        expect(reviewed).not.toMatch(/Jordan|hello@example/i);
        const reply = panel.getByLabel("Paste the rewritten reply here");
        await reply.fill(reviewed);
        await click("Restore names locally");
        await expect(reply).toHaveValue(/Jordan at hello@example\.com/i);
        break;
      case "support-ticket":
        await click("Build report");
        await panel.getByRole("checkbox").last().check();
        expect(await txt()).not.toContain("test@example.com");
        break;
      case "compare-estimates":
        expect(await txt()).toMatch(/Cleanup excluded/);
        await click("Related wording");
        await finish();
        expect(await txt()).toMatch(/Installation included/);
        break;
      case "listening-queue":
        await click("Set up chapters");
        await click("Make audiobook");
        await finish();
        expect(wav(await get("Save WAV", /wav$/))).toBeGreaterThan(0.2);
        break;
      case "feedback":
        expect(await txt()).toContain("Row 4");
        break;
      case "missing-receipts": {
        const csv = (await get("Save exceptions", /csv$/)).toString();
        expect(csv).toContain("South Books");
        expect(csv).not.toContain("River Market");
        break;
      }
      case "clean-contacts":
        await click("Merge pair");
        expect((await get("Save CSV", /csv$/)).toString().split("\n")).toHaveLength(3);
        break;
      case "handwriting":
        await expect(panel.locator("canvas.wf-preview").first()).toHaveCSS("touch-action", "auto");
        await click("Read line");
        await finish();
        await expect(panel.locator(".wf-report textarea")).toHaveValue("Bread and butter");
        expect((await txt()).trim()).toBe("Bread and butter");
        break;
      case "product-photos":
      case "blur-faces": {
        await expect(panel.locator("canvas.wf-preview").first()).toHaveCSS(
          "touch-action", tool.id === "blur-faces" ? "none" : "auto",
        );
        if (tool.id === "blur-faces") {
          await expect(panel.locator(".wf-card")).toContainText("1 mask");
          await panel.getByRole("checkbox").check();
        }
        const png = await get("Save PNG", /png$/);
        expect(png.toString("ascii", 1, 4)).toEqual("PNG");
        if (tool.id === "product-photos") expect(png.readUInt32BE(16)).toEqual(1200);
        break;
      }
      case "searchable-pdf": {
        const bytes = await get("Save PDF", /pdf$/);
        // Inspect the actual text layer, since Extract can also fall back to OCR.
        const extracted = await page.evaluate(async (data) => {
          const url = "https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.624/build/";
          const pdfjs = await import(url + "pdf.min.mjs");
          pdfjs.GlobalWorkerOptions.workerSrc = url + "pdf.worker.min.mjs";
          const doc = await pdfjs.getDocument({ data: Uint8Array.fromBase64(data) }).promise;
          const page = await doc.getPage(1);
          const content = await page.getTextContent();
          await doc.destroy();
          return content.items.map((i) => i.str).join(" ");
        }, bytes.toString("base64"));
        expect(extracted).toMatch(/lemon/i);
        await page.goto("/extract");
        await page
          .locator('[data-panel="extract"] input[type=file]')
          .setInputFiles({ name: "test.pdf", mimeType: "application/pdf", buffer: bytes });
        await expect(page.locator('[data-panel="extract"] textarea').first()).toHaveValue(/lemon/i, {
          timeout: 30000,
        });
        break;
      }
      case "fill-forms":
        await panel.locator(".wf-input").fill("River");
        await panel.getByRole("checkbox").check();
        const bytes = await get("Save filled forms", /pdf$/);
        const answer = await page.evaluate(async (data) => {
          const { PDFDocument } = await import(
            "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js"
          );
          return (await PDFDocument.load(Uint8Array.fromBase64(data)))
            .getForm()
            .getTextField("Guest name")
            .getText();
        }, bytes.toString("base64"));
        expect(answer).toBe("River");
        break;
      case "translate-subtitles":
        expect((await get("Save SRT", /srt$/)).toString()).toMatch(/00:00:02,500[\s\S]+(morning|hello|thank)/i);
        break;
      case "speaker-turns":
        expect(await txt()).toMatch(/Speaker [AB]/);
        break;
      case "edit-audio": {
        await click("Mark repeats");
        const words = panel.locator(".wf-words button");
        const marked = panel.locator('.wf-words button[aria-pressed="true"]');
        await expect(marked).toHaveCount(5);
        await expect(marked.first()).toHaveCSS("color", "rgb(26, 12, 5)");
        await expect(marked.first()).toHaveCSS("background-color", "rgb(255, 138, 74)");
        await expect(marked.first()).toHaveCSS("text-decoration-line", "line-through");
        // Simulate a reader looking ahead. The highlight should still track
        // playback while the scroller stays at their chosen position.
        const transcript = panel.locator(".wf-words");
        const manual = await transcript.evaluate(el => {
          el.style.maxHeight = "90px";
          el.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));
          el.scrollTop = el.scrollHeight;
          return el.scrollTop;
        });
        expect(manual).toBeGreaterThan(0);
        const previewButton = panel.getByRole("button", { name: "Preview edit" });
        await previewButton.focus();
        await previewButton.click();
        const player = panel.getByLabel("Edited recording", { exact: true });
        const transport = panel.getByRole("group", { name: "Edited recording controls" });
        await expect(transport.locator(".round")).toBeFocused();
        await expect.poll(() => player.evaluate(a => a.currentTime)).toBeGreaterThan(0);
        await expect(panel.locator('.wf-words [aria-current="true"][aria-pressed="false"]')).toHaveCount(1);
        expect(await transcript.evaluate(el => el.scrollTop)).toBe(manual);
        await transcript.evaluate(el => el.style.removeProperty("max-height"));
        await transport.getByRole("button", { name: "Pause" }).click();
        await expect(panel.locator('.wf-words [aria-current="true"]')).toHaveCount(0);
        await transport.getByRole("slider").press("Home");
        await expect.poll(() => player.evaluate(a => a.currentTime)).toBe(0);
        await words.nth(5).click();
        await expect(marked).toHaveCount(4);
        await expect(player).toHaveCount(0);
        await expect(panel.getByRole("button", { name: "Save WAV" })).toHaveCount(0);
        await words.nth(5).click();
        await click("Preview edit");
        const preview = await player.evaluate(async a => {
          const data = await (await fetch(a.src)).arrayBuffer();
          return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
        });
        const file = await get("Save WAV", /wav$/);
        expect(wav(file)).toBeGreaterThan(2.5);
        expect(wav(file)).toBeLessThan(3.6);
        expect([...createHash("sha256").update(file).digest()]).toEqual(preview);
        await expect(page.locator("#saveNotice")).toHaveText("Download started");
        await click("Reset");
        await expect(marked).toHaveCount(0);
        await panel.locator(".wf-find summary").click();
        const search = panel.getByLabel("Mark a word or phrase");
        await search.fill("life gives");
        await search.press("Enter");
        await expect(marked).toHaveCount(4);
        break;
      }
      case "bleep":
        await panel.locator(".wf-words button").first().click();
        await click("Preview edit");
        expect(wav(await get("Save WAV", /wav$/))).toBeGreaterThan(0.5);
        break;
      case "clip-proof":
      case "find-sound":
        await panel.locator(".wf-list button").first().click();
        expect(wav(await get("Save WAV", /wav$/))).toBeGreaterThan(0.1);
        if (tool.id === "find-sound") {
          await page.evaluate(() => document.fonts.ready);
          const overflow = await panel.locator(".wf-list button").evaluateAll(buttons =>
            buttons.filter(button => button.scrollHeight > button.clientHeight + 1)
              .map(button => button.innerText)
          );
          expect(overflow, "Sound labels must fit inside each result button at 320 px").toEqual([]);
        }
        break;
    }
    if (process.env.QA_DESIGN === "1")
      await test.info().attach(tool.id + "-result.png", {
        body: await page.screenshot({ fullPage: true, animations: "disabled" }),
        contentType: "image/png",
      });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  });

test("workflow batch PDFs use the shared answer only in checked fields", async ({ page }) => {
  await page.goto("/fill-forms");
  const files = await page.evaluate(async () => {
    const { PDFDocument } = await import("https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js");
    const doc = await PDFDocument.create(),
      sheet = doc.addPage();
    const input = doc.getForm().createTextField("Full name");
    input.addToPage(sheet);
    input.setText("Original");
    return (await doc.save()).toBase64();
  });
  const main = page.getByRole("main");
  await main.locator("input[type=file]").setInputFiles(
    ["first.pdf", "second.pdf"].map((name) => ({
      name,
      mimeType: "application/pdf",
      buffer: Buffer.from(files, "base64"),
    })),
  );
  await main.locator(".wf-input").fill("River");
  await main.getByRole("checkbox").first().check();
  const result = await download(page, main.getByText("Save filled forms"), /zip$/);
  const answers = await page.evaluate(async (data) => {
    const { unzipSync } = await import("https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js");
    const { PDFDocument } = await import("https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js");
    const files = unzipSync(Uint8Array.fromBase64(data));
    return Promise.all(
      Object.values(files).map(async (bytes) =>
        (await PDFDocument.load(bytes)).getForm().getTextField("Full name").getText(),
      ),
    );
  }, result.toString("base64"));
  expect(answers).toEqual(["River", "Original"]);
});
