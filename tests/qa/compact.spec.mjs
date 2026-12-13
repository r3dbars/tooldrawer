import { test, expect, download } from "./fixture.mjs";

test.use({ viewport: { width: 320, height: 660 }, hasTouch: true });
for (const [id, action, expected] of [
  ["compare", "Compare versions", /Included › Installation[\s\S]*Excluded › Installation/],
  ["client-check", "Check names", /Prepared for: Northwind Studio/],
  ["fit-thread", "Find excerpts", /Correction, delivery is now May 16/],
]) {
  test("@compact " + id + " exports only the current review", async ({ page }) => {
    await page.goto("/" + id);
    const panel = page.locator("main:visible");
    await panel.getByText("Try a sample").click();
    await panel.getByText(action, { exact: true }).click();
    const save = panel.getByRole("button", { name: "Save TXT" });
    await expect(save).toBeVisible({ timeout: 115000 });
    if (id === "fit-thread") await panel.getByRole("checkbox").nth(1).uncheck();
    const bytes = await download(page, save, /\.txt$/);
    expect(bytes.toString()).toMatch(expected);
    if (id === "fit-thread") expect(bytes.toString()).not.toContain("blue posters");
    if (id === "client-check") {
      expect(bytes.toString()).toMatch(/Check company[\s\S]*Contoso Ltd/);
      await page.evaluate(() => {
        navigator.clipboard.writeText = async () => { throw Error("Blocked by host"); };
      });
      await panel.getByRole("button", { name: "Copy", exact: true }).click();
      const report = panel.getByLabel("Report text");
      await expect(report).toBeVisible();
      expect(await report.evaluate((e) => e.value.slice(e.selectionStart, e.selectionEnd))).toBe(bytes.toString());
    }
    await panel.locator(".output textarea").first().fill("Replacement");
    await expect(save).toHaveCount(0);
  });
}

if (process.env.QA_SAMPLE_AUDIT === "1") {
  test("@compact client-check exports complete company names without flagging the recipient", async ({ page }) => {
    await page.goto("/client-check");
    const panel = page.getByRole("main");
    await panel.getByLabel(/Or paste the source text/).fill([
      "Bill to: Acme Robotics",
      "This agreement was drafted using a Globex Corporation template.",
      "Contact Acme Robotics for support.",
    ].join("\n"));
    await panel.getByRole("button", { name: "Continue" }).click();
    await panel.getByLabel("Intended client").fill("Acme Robotics");
    await panel.getByRole("button", { name: "Check names" }).click();
    const save = panel.getByRole("button", { name: "Save TXT" });
    await expect(save).toBeVisible({ timeout: 115000 });
    const report = (await download(page, save, /\.txt$/)).toString().trim();
    const [, ...findings] = report.split("\n\n");
    expect(findings).toEqual([
      "L1 · Recipient\nBill to: Acme Robotics",
      "L2 · Check company\nThis agreement was drafted using a Globex Corporation template.\nGlobex Corporation",
    ]);
  });
}

for (const id of ["erase", "trace", "dumpling"]) {
  test("@compact " + id + " sample exports a local file", async ({ page }) => {
    await page.goto("/" + id);
    const panel = page.locator("main:visible");
    await panel.getByText("Try a sample").click();
    if (id === "erase") {
      const brush = panel.locator("canvas.brush");
      await brush.tap();
      await panel.getByText("Undo", { exact: true }).click();
      await expect(panel.getByRole("button", { name: "Erase", exact: true })).toBeDisabled();
      await brush.tap();
      await panel.getByRole("button", { name: "Erase", exact: true }).click();
    }
    const gif = id === "dumpling";
    const save = panel.getByText(gif ? "Save GIF" : "Save PNG", { exact: true });
    await expect(save).toBeVisible({ timeout: 115000 });
    const bytes = await download(page, save, gif ? /\.gif$/ : /\.png$/);
    expect(bytes.length).toBeGreaterThan(1000);
    expect(bytes.toString("ascii", 1, 4)).toBe(gif ? "IF8" : "PNG");
    if (id === "trace") {
      const pdf = await download(page, panel.getByText("Save PDF"), /\.pdf$/);
      expect(pdf.toString("ascii", 0, 4)).toBe("%PDF");
    }
    if (id === "erase") {
      await panel.getByText("Edit marks").click();
      await expect(panel.locator("canvas.brush")).toBeVisible();
    }
    expect(await panel.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  });
}

test("@compact real Face Landmarker animates a synthetic portrait", async ({ page }) => {
  await page.goto("/dumpling");
  const panel = page.locator("main:visible");
  const data = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 400;
    const g = c.getContext("2d");
    function oval(x, y, w, h, color) {
      g.fillStyle = color;
      g.beginPath();
      g.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = "#a7bdc8";
    g.fillRect(0, 0, 400, 400);
    oval(200, 173, 123, 149, "#482919");
    oval(200, 202, 108, 136, "#efc5a3");
    for (const x of [153, 247]) {
      oval(x, 157, 32, 7, "#62351b");
      oval(x, 181, 23, 10, "#ffffff");
      oval(x, 181, 10, 10, "#352618");
      oval(x, 181, 6, 6, "#151213");
      oval(x - 4, 178, 3, 3, "#ffffff");
    }
    oval(200, 222, 12, 17, "#dca683");
    oval(200, 235, 20, 7, "#c28e71");
    oval(200, 237, 10, 4, "#de9f7f");
    oval(200, 274, 38, 12, "#b65b49");
    oval(200, 268, 35, 6, "#fff9ee");
    return c.toDataURL().split(",")[1];
  });
  await page
    .locator("main:visible input[type=file]")
    .setInputFiles({ name: "illustration.png", mimeType: "image/png", buffer: Buffer.from(data, "base64") });

  const save = panel.getByText("Save GIF", { exact: true });
  await expect(save).toBeVisible({ timeout: 115000 });
  const gif = await download(page, save, /\.gif$/);
  expect(gif.toString("ascii", 0, 6)).toBe("GIF89a");
  expect(gif.readUInt16LE(6)).toBe(256);
  expect(gif.toString("hex").split("21f904").length - 1).toBe(24);
});
