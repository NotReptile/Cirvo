import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(20));
});

test("Cirvo color picker updates existing settings and validates HEX", async ({ page }) => {
  await page.locator("#open-profile").click();
  await page.locator('[data-settings-tab="appearance"]').first().click();
  const input = page.locator("#ap-accent");
  const trigger = input.locator("..").locator("button");
  await trigger.click();
  const picker = page.locator(".cirvo-input-picker");
  await expect(picker).toBeVisible();
  const hex = picker.locator('input[type="text"]');
  await hex.fill("#12");
  await picker.getByRole("button", { name: "Применить" }).click();
  await expect(picker).toBeVisible();
  await hex.fill("#123abc");
  await hex.press("Enter");
  await expect(input).toHaveValue("#123abc");
  await expect(picker).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim())).toBe("#123abc");
});

test("the color plane and hue update the HEX value before the user applies it", async ({ page }) => {
  await page.locator("#open-profile").click();
  await page.locator('[data-settings-tab="appearance"]').click();
  const input = page.locator("#ap-accent");
  const starting = await input.inputValue();
  await input.locator("..").locator("button").click();
  const picker = page.locator(".cirvo-color-picker");
  const hex = picker.getByLabel("HEX");
  await hex.fill("#ff0000");
  const plane = picker.locator(".cirvo-color-plane");
  await plane.press("Shift+ArrowLeft");
  await expect(hex).toHaveValue("#ff1919");
  await picker.getByLabel("Оттенок").fill("120");
  await expect(hex).toHaveValue("#19ff19");
  await plane.click({ position: { x: 65, y: 82 } });
  const picked = await hex.inputValue();
  expect(picked).toMatch(/^#[0-9a-f]{6}$/);
  expect(picked).not.toBe("#19ff19");
  await expect(input).toHaveValue(starting);
  await picker.getByRole("button", { name: "Применить" }).click();
  await expect(input).toHaveValue(picked);
});

test("Cirvo audit calendar changes and clears the filter within a small window", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().modal = "audit";
    qa.render();
  });
  const input = page.locator("#audit-filter-from");
  const trigger = input.locator("..").locator("button");
  await trigger.click();
  const picker = page.locator(".cirvo-input-picker");
  await expect(picker).toBeVisible();
  const box = (await picker.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(800);
  expect(box.y + box.height).toBeLessThanOrEqual(600);
  const day = picker.locator('.cirvo-calendar-grid button').first();
  const value = await day.getAttribute("aria-label");
  await day.click();
  await expect(input).toHaveValue(value!);
  await trigger.click();
  await picker.getByRole("button", { name: "Очистить" }).click();
  await expect(input).toHaveValue("");
  await trigger.click();
  await picker.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("Tab and Shift+Tab stay inside an open settings dialog", async ({ page }) => {
  await page.locator("#open-profile").click();
  await page.locator('[data-modal-close].settings-close').focus();
  for (let i = 0; i < 45; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  }
  await page.locator('[data-settings-tab="profile"]').first().focus();
  await page.keyboard.press("Shift+Tab");
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
});

test("cropping an animated avatar keeps both frames and their timing", async ({ page }) => {
  let uploaded: Buffer | undefined;
  await page.route("**/api/v1/uploads", (route) => {
    const body = route.request().postDataBuffer()!;
    const start = body.indexOf("GIF89a");
    const end = body.indexOf("\r\n--",start);
    uploaded = body.subarray(start, end);
    return route.fulfill({ json: { id: "qa-avatar-media" } });
  });
  await page.route("**/api/v1/users/me/avatar", (route) =>
    route.fulfill({ json: { avatarMediaId: "qa-avatar-media" } }),
  );
  await page.locator("#open-profile").click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#profile-avatar-upload").click();
  await (await chooser).setFiles({
    name: "animated.gif", mimeType:"image/gif",
    buffer:Buffer.from("R0lGODlhDAAIAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAADAAIAAAIEgABCBxIsKDBgwgTKlzIsGHBgAAh+QQBDAABACwAAAAADAAIAIEAAP8AAAAAAAAAAAAIEgABCBxIsKDBgwgTKlzIsGHBgAA7","base64")
  });
  await page.locator("dialog.avatar-crop input[name=zoom]").fill("2");
  await page.locator("dialog.avatar-crop .primary").click();
  await expect(page.locator("#profile-avatar-remove")).toBeAttached();
  await expect(page.locator('#profile-editor-preview [data-profile-local="avatar"]')).toBeVisible();
  expect(uploaded).toBeUndefined();
  await page.locator("#profile-save").click();
  await expect(page.locator(".profile-edit-bar")).toBeHidden();
  expect(uploaded).toBeDefined();
  const result = await page.evaluate(async (data) => {
    const decoder = new ImageDecoder({type:"image/gif",data:Uint8Array.from(atob(data), c => c.charCodeAt(0))});
    try {
      await decoder.tracks.ready;
      const samples = [];
      for(let i=0;i<decoder.tracks.selectedTrack!.frameCount;i++) {
        const {image}=await decoder.decode({frameIndex:i});
        samples.push([image.displayWidth,image.displayHeight,image.duration]);
        image.close();
      }
      return samples;
    } finally {decoder.close();}
  }, uploaded!.toString("base64"));
  expect(result).toEqual([[4,4,70000],[4,4,120000]]);
});
