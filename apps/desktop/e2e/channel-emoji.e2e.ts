import { expect, test } from "@playwright/test";

test("a channel emoji can be uploaded, picked and displayed in another channel", async ({page}) => {
  const mediaId = "dfc3c4b8-2b18-410b-910d-526ee8a01caa";
  const emoji = {mediaId, workspaceId: "qa-ws", workspaceName: "Проверка Cirvo", name: "салют"};
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
  let library: typeof emoji[] = [];
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", (route) => route.fulfill({json: {items: []}}));
  await page.route("**/api/v1/emojis", (route) => route.fulfill({json: {items: library}}));
  await page.route(`**/api/v1/emojis/${mediaId}`, (route) => route.fulfill({contentType: "image/gif", body: gif}));
  await page.route("**/api/v1/uploads", (route) => {
    expect(route.request().headers()["content-type"]).toContain("multipart/form-data");
    return route.fulfill({status: 201, json: {id: mediaId, contentType: "image/gif"}});
  });
  await page.route("**/api/v1/workspaces/qa-ws/emojis", (route) => {
    expect(route.request().postDataJSON()).toEqual({mediaId});
    library = [emoji];
    return route.fulfill({status: 201, json: emoji});
  });
  await page.route("**/api/v1/channels/qa-other/messages", (route) => {
    const body = route.request().postDataJSON().body;
    return route.fulfill({status: 201, json: {
      id: "emoji-message", channelId: "qa-other", authorId: "qa-me", body, createdAt: "2026-12-08T12:00:00Z",
    }});
  });
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(4);
    const state = qa.state();
    qa.render();
  });
  await page.locator("#composer-emoji").click();
  const picker = page.getByRole("dialog", {name: "Выбор эмодзи"});
  await expect(picker.locator(".ep-section-title").first()).toHaveText("Часто используемые");
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    picker.getByRole("button", {name: "Добавить эмодзи", exact: true}).click(),
  ]);
  await chooser.setFiles({name: "салют.gif", mimeType: "image/gif", buffer: gif});
  const preview = page.locator("dialog.ep-preview");
  await expect(preview.locator(".ep-preview-image")).toBeVisible();
  await expect(preview.getByRole("textbox")).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest("dialog.ep-preview")))).toBe(true);
  const destination = preview.locator('select[name="workspace"]');
  await expect(destination).toHaveValue("qa-ws");
  await preview.getByRole("button", {name: "Готово", exact: true}).click();
  const group = picker.getByRole("button", {name: "Проверка Cirvo"});
  await expect(group).toBeVisible();
  await group.click();
  await expect(group).toHaveAttribute("aria-current", "true");
  await expect(picker.locator(".ep-body .ep-emoji")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    state.channels.push({...state.channels[0], id: "qa-other", name: "другой"});
    state.selectedChannelId = "qa-other";
    state.messages = [];
    qa.render();
  });
  await page.locator("#composer-emoji").click();
  await picker.getByRole("searchbox", {name: "Поиск эмодзи"}).fill("салют");
  const custom = picker.locator(".ep-emoji").filter({has: page.getByRole("img", {name: "салют"})});
  await expect(custom).toHaveCount(1);
  await custom.click();
  await page.locator('#send-form textarea[name="body"]').press("Enter");
  await expect(page.locator('[data-id="emoji-message"] .channel-emoji-image img')).toBeVisible();
});
