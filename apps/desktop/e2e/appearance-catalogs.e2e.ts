import { expect, test } from "@playwright/test";

test("appearance catalogs keep their grid, keyboard focus and scroll position", async ({ page }) => {
  await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(10); qa.state().modal = "settings"; qa.state().settings.tab = "profile"; qa.render();
  });
  for (const kind of ["decoration", "effect", "message-card"]) {
    const tile = page.locator(`[data-open-catalog="${kind}"]`);
    await expect(tile.locator("xpath=..")).toHaveClass(/style-options/);
    await expect(tile.locator(".catalog-tile-copy small")).not.toHaveText("0");
    await tile.scrollIntoViewIfNeeded();
    const scroll = await page.locator(".settings-content-body").evaluate(el => el.scrollTop);
    await tile.focus(); await page.keyboard.press("Enter");
    const back = page.locator("[data-catalog-back]");
    await expect(back).toBeFocused();
    await expect(back).toHaveAccessibleName(/Назад к профилю|Back to profile/);
    await page.keyboard.press("Enter");
    await expect(tile).toBeFocused();
    expect(await page.locator(".settings-content-body").evaluate(el => el.scrollTop)).toBeCloseTo(scroll, 0);
  }
  await page.locator('[data-settings-tab="appearance"]').click();
  const tile = page.locator("#ap-theme-catalog");
  await expect(tile.locator("xpath=..")).toHaveClass(/theme-grid/);
  await tile.focus(); await page.keyboard.press("Enter");
  await expect(tile).toHaveAccessibleName(/Назад к внешнему виду|Back to appearance/);
  await page.keyboard.press("Enter");
  await expect(tile).toBeFocused();
  await page.locator('[data-settings-tab="language"]').click();
  await page.locator("#settings-locale").selectOption("en", { force: true });
  await page.getByRole("button", { name: "Profile", exact: true }).click();
  await page.locator('[data-open-catalog="message-card"]').click();
  await expect(page.locator("[data-catalog-back]")).toHaveAccessibleName("Back to profile");
  await expect(page.locator("[data-catalog-back]")).toContainText("All cards");
});
