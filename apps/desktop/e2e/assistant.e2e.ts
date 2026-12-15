import { expect, test } from "@playwright/test";

test("one assistant profile survives a model switch; disabling removes the chat controls", async ({ page }) => {
  let enabled = true, state = "idle", activeModel = "";
  let statusFails = false;
  let catalogFails = false;
  const catalogQueries: string[] = [];
  const operations: string[] = [];
  const models = [{ id: "local-small", label: "Малая модель" }, { id: "local-medium", label: "Средняя модель" }];
  const settings = { assistantProvider: "ollama", assistantEnabled: true, assistantModel: "local-small",
    assistantModels: [], assistantEndpoint: "", musicEnabled: true, musicLibraryFolder: "", musicCatalogUrl: "" };
  await page.route("**/api/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    let result: unknown = {items: []};
    if (path.endsWith("/assistant/status")) {
      if (statusFails) return route.fulfill({ status: 503, json: {} });
      result = {enabled, state, activeModel};
    }
    if (path.endsWith("/assistant/models")) {
      catalogQueries.push(new URL(req.url()).searchParams.get("provider") || "");
      if (catalogFails) return route.fulfill({ status: 503, json: {} });
      result = {managed:true, items:models};
    }
    if (path.endsWith("/server/bots")) {
      if (req.method() === "PUT") { Object.assign(settings, req.postDataJSON()); enabled = settings.assistantEnabled; }
      result = settings;
    }
    if (path.endsWith("/assistant/load")) { operations.push(req.postDataJSON().model); state = "loading"; }
    if (path.endsWith("/assistant/unload")) { operations.push("unload"); state = "unloading"; }
    await route.fulfill({ json:result });
  });
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(8);
    const s = qa.state();
    s.members[0].role = "owner";
    s.members[1].username = "assistant"; // An existing person with the same handle.
    s.members.push({userId:"assistant",username:"assistant",displayName:"Ассистент Cirvo",role:"bot.assistant",bot:"assistant"});
    s.wsRoles = [
      {id:"owner-role",code:"owner",name:"Владелец",position:100,hoisted:true,memberUserIds:[]},
      {id:"assistant-role",code:"bot.assistant",bot:"assistant",name:"Ассистент",position:30,hoisted:true,memberUserIds:[]},
    ];
    qa.render();
  });
  const row = page.locator(".member-sidebar-list button[data-assistant-profile]");
  const group = row.locator("xpath=ancestor::ul/preceding-sibling::*[1]");
  await expect(row).toHaveCount(1);
  await expect(group).toHaveText("Ассистент — 1");
  await row.focus();
  await page.keyboard.press("Enter");
  const profile = page.locator(".user-profile-popup.assistant-profile");
  await expect(profile.locator("[data-assistant-state]")).toContainText("Готов к вопросу");
  await expect(profile.locator(".assistant-role")).toHaveText("Ассистент");
  await expect(profile.locator("button")).toHaveCount(1);
  await expect(profile.locator("button")).toBeFocused();
  await expect(profile).not.toHaveAttribute("aria-modal", "true");
  const rowBox = (await row.boundingBox())!;
  const profileBox = (await profile.boundingBox())!;
  expect(profileBox.x + profileBox.width).toBeLessThan(rowBox.x);
  statusFails = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator(".assistant-profile [data-assistant-state]")).toHaveText("Сервис недоступен");
  await expect(group).toHaveText(/Не в сети — 11/i);
  statusFails = false;
  await page.keyboard.press("Escape");
  await expect(profile).toHaveCount(0);
  await expect(row).toBeFocused();
  await page.locator("#composer-assistant").click();
  const composer = page.locator("#send-form textarea");
  await expect(composer).toHaveValue("@assistant: ");
  await composer.fill("@assis");
  await expect(page.locator("#mention-popup .mention-item")).toHaveCount(2);
  await composer.press("Tab");
  await expect(composer).toHaveValue("@assistant: ");
  state = "online";
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(group).toHaveText("Ассистент — 1");
  await expect(page.locator(".member-sidebar-group").first()).toHaveText("Владелец — 1");
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, s = qa.state();
    s.admin.settings = { canManageBots:true }; s.modal = "admin"; s.admin.tab = "settings"; qa.render();
  });
  await page.locator("[data-admin-tab=bots]").click();
  const model = page.locator("select[name=managedModel]");
  await expect(page.getByRole("combobox", { name: "Модель для ответов", exact: true })).toBeVisible();
  const provider = page.locator("select[name=assistantProvider]");
  await expect(model.locator("option")).toHaveCount(2);
  await expect(model).toHaveValue("local-small");
  await expect(provider.locator('option[value="ollama"]')).toHaveText("Модели сервера (Ollama)");
  await model.selectOption("local-medium", {force:true});
  await expect(page.locator("[data-model-choice]")).toContainText("После сохранения");
  await expect(page.locator("[data-model-action=load]")).toBeDisabled();
  expect(settings.assistantModel).toBe("local-small");
  await page.locator("#admin-save").click();
  await expect(page.locator("#admin-save")).toBeHidden();
  await expect(page.locator("[data-model-action=load]")).toBeEnabled();
  expect(settings.assistantModel).toBe("local-medium");
  expect(operations).toEqual([]);
  await page.locator("[data-admin-tab=settings]").click();
  await page.locator("[data-admin-tab=bots]").click();
  await expect(model).toHaveValue("local-medium");
  expect(operations).toEqual([]);
  await page.locator("[data-model-action=load]").click();
  await expect(page.locator(".assistant-runtime progress")).toBeVisible();
  expect(operations).toEqual(["local-medium"]);
  activeModel = "Средняя модель"; state = "online";
  await expect(page.locator(".assistant-runtime strong")).toHaveText("В сети");
  await expect(page.locator(".assistant-runtime span")).toHaveText("Средняя модель");
  await page.locator("[data-model-action=unload]").click();
  await expect(page.locator(".assistant-runtime strong")).toHaveText("Выгрузка модели");
  state = "ready"; activeModel = "";
  await expect(page.locator(".assistant-runtime progress")).toBeHidden();
  expect(operations).toEqual(["local-medium","unload"]);
  await expect(model).toHaveValue("local-medium");
  expect(settings.assistantModel).toBe("local-medium");

  await provider.selectOption("chat_completions", {force:true});
  const apiModel = page.getByLabel("Идентификатор модели");
  await expect(apiModel).toHaveValue("");
  await apiModel.fill("example/translate");
  await page.getByLabel("Адрес API чата").fill("https://llm.example.com/v1/chat/completions");
  await page.locator("#admin-bots-form [type=submit]").click();
  await expect(page.locator("#admin-bots-form [type=submit]")).toHaveText("Сохранить");
  await expect(provider).toHaveValue("chat_completions");
  expect(settings.assistantModel).toBe("example/translate");

  catalogFails = true;
  await provider.selectOption("ollama", {force:true});
  await expect(page.getByText("Не удалось получить список моделей Ollama.")).toBeVisible();
  await expect(page.locator("[data-model-action=load]")).toBeDisabled();
  catalogFails = false;
  await page.getByRole("button", {name: "Повторить загрузку списка"}).click();
  await expect(model.locator("option")).toHaveCount(3);
  await expect(model).toHaveValue("");
  await model.selectOption("local-medium", {force:true});
  await page.locator("#admin-bots-form [type=submit]").click();
  await expect(model.locator("option")).toHaveCount(2);
  await expect(model).toHaveValue("local-medium");
  expect(settings.assistantProvider).toBe("ollama");
  expect(settings.assistantModel).toBe("local-medium");
  expect(catalogQueries.length).toBeGreaterThanOrEqual(4);
  expect(new Set(catalogQueries)).toEqual(new Set(["ollama"]));

  await expect(page.locator("#admin-bots-form [type=submit]")).toBeHidden();
  await page.locator('[name=assistantEnabled]').uncheck();
  await page.locator("#admin-bots-form [type=submit]").click();
  await expect(row).toHaveCount(0);
  await expect(page.locator("#composer-assistant")).toBeHidden();
  expect(settings.musicEnabled).toBe(true);
});
