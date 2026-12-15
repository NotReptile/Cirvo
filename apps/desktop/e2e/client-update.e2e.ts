import { expect, test } from "@playwright/test";
import pkg from "../package.json" with { type: "json" };

test("manual update check distinguishes an unavailable server, current and newer releases", async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(3);
    const { uiContext } = await import("/src/app/state.ts");
    uiContext.httpClient.baseUrl = "https://chat.example.com";
    let checks = 0;
    (window as any).__TAURI_INTERNALS__ = {
      invoke: async (method: string) => {
        if (method !== "check_server_update") return;
        if (++checks === 1) throw new Error("offline");
        return checks === 2 ? null : { version: "0.7.0", notes: null };
      },
    };
    qa.state().modal = "settings";
    qa.state().settings.tab = "server";
    qa.render();
  });
  const check = page.locator("#client-update");
  await expect(page.getByText(`Cirvo ${pkg.version}`, { exact: true })).toBeVisible();
  await check.click();
  await expect(page.getByText("Не удалось проверить обновления на этом сервере.")).toBeVisible();
  await check.click();
  await expect(page.getByText("На сервере нет более новой версии.")).toBeVisible();
  await check.click();
  await expect(check).toHaveText("Установить");
  await expect(page.locator("#update-banner-text")).toContainText("0.7.0");
});
