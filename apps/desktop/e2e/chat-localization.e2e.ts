import { expect, test } from "@playwright/test";

test("language changes update chat navigation, invites and direct messages", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({
    json: route.request().url().endsWith("/realtime/ticket") ? { ticket: "qa-ticket" } : { items: [] },
  }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(3));

  const setLanguage = async (value: string) => {
    await page.locator("#open-profile").click();
    await page.locator('[data-settings-tab="language"]').click();
    await page.locator("#settings-locale").selectOption(value, { force: true });
    await expect(page.locator("html")).toHaveAttribute("lang", value);
    await page.locator(".settings-close").click();
  };
  await setLanguage("en");
  await expect(page.locator("#open-profile")).toHaveAttribute("data-tooltip", "Settings");
  await expect(page.locator("#open-ws-menu")).toContainText("Проверка Cirvo");
  await page.locator("#open-ws-menu").click();
  await expect(page.locator('[data-ws-menu="settings"]')).toHaveText("Server settings");
  await expect(page.locator('[data-ws-menu="create-category"]')).toHaveText("Create category");
  await page.locator('[data-ws-menu="invite"]').click();
  const ttl = page.locator('#create-invite select[name="ttl"]');
  await expect(ttl).toHaveAttribute("aria-label", "Expires after");
  await expect(ttl.locator("option")).toHaveText(["Never", "1 hour", "1 day", "7 days", "30 days"]);
  const submit = page.locator("#create-invite button[type=submit]");
  await expect(submit).toHaveAccessibleName("Create invite");
  await expect(submit).toHaveText("Create");
  await page.locator(".modal-close-btn").click();

  await page.locator("#ws-rail-dm").click();
  await expect(page.locator(".ch-panel-title")).toHaveText("Direct messages");
  await expect(page.locator(".dm-list-title span").first()).toHaveText("Conversations");
  await setLanguage("ru");
  await expect(page.locator(".ch-panel-title")).toHaveText("Личные сообщения");
  await expect(page.locator(".dm-list-title span").first()).toHaveText("Прямые сообщения");
  await expect(page.locator("#open-profile")).toHaveAttribute("data-tooltip", "Настройки");
});
