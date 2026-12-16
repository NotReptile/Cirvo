import { expect, test, type Page } from "@playwright/test";

async function openAdmin(page: Page, locale = "ru", legacy = false) {
  const settings = {
    maxUsers: 70, maxWorkspaces: 3, maxChannelsPerWorkspace: 25, maxMessageBytes: 12000,
    maxAttachmentBytes: 1_000_000, storageQuotaBytes: 1024, messageRetentionDays: 0,
    registrationOpen: true, canManageBots: true, updatedAt: "2026-03-19T13:41:00Z",
  };
  const bots = {
    assistantEnabled: true, assistantProvider: "ollama", assistantEndpoint: "", assistantModel: "small",
    assistantModels: [], musicEnabled: true, musicLibraryFolder: "Audio", musicCatalogUrl: "http://music.test/catalog.json",
    ...legacy ? {} : {assistantBanner: "valley", musicBotName: "Lyra", musicBotBanner: "vinyl", musicAutoSave: true, musicShowUploader: false, musicCacheAvailable: true},
  };
  const requests: {path: string; data?: Record<string, unknown>}[] = [];
  const failure = { bots: false, list: false };
  const users = [
    {id: "root", username: "admin", displayName: "Alex", isRoot: true, email: "owner@example.test"},
    {id: "guest", username: "night_music", displayName: "Dana", email: "dana@example.test"},
    {id: "other", username: "visitor", displayName: "A very long profile name that should wrap", email: "visitor.with.an.extremely.long.address@example.test"},
  ].map(u => ({...u, createdAt: "2026-03-19T12:41:00Z"}));
  await page.addInitScript(lang => localStorage.setItem("cirvo:locale", lang), locale);
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/v1/server/", "");
    if (req.method() === "PUT") {
      const data = req.postDataJSON();
      requests.push({path, data});
      if (path === "bots" && failure.bots) return route.fulfill({status: 503, json: {}});
      if (path === "settings") Object.assign(settings, data);
      if (path === "bots") Object.assign(bots, data);
    } else if (req.method() === "DELETE") {
      requests.push({path});
      return route.fulfill({status: 204});
    }
    if (failure.list && path.endsWith("assistant/models")) return route.fulfill({status: 503, json: {}});
    const responses: Record<string, unknown> = {
      settings, bots, users: {items: users, total: users.length},
      "bots/library-folders": {items: ["", "Audio", "Audio/Albums"], onlineCatalogUrl: "http://music.test/catalog.json"},
      "assistant/models": {items: [{id:"small",label:"Mini"}, {id:"medium",label:"Medium"}]},
      "assistant/status": {enabled: true, state: "online", activeModel: "Mini"},
      metrics: {userCount: 9, bannedUserCount: 1, workspaceCount: 2, channelCount: 13, messageCount: 117,
        activeSessions24h: 4, mediaObjectCount: 15, storageBytes: 3_120_000, databaseSizeBytes: 8_000_000,
        musicLibraryBytes: 445_500_000, storageQuotaBytes: 0},
    };
    return route.fulfill({json: responses[path] ?? {items: []}});
  });
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(initial => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(3);
    const state = qa.state();
    state.me.isRoot = true;
    state.admin.settings = initial;
    state.modal = "admin";
    qa.render();
  }, settings);
  return {requests, failure};
}

test("one draft covers settings and bots, retries only failed requests, keeps byte limits exact", async ({page}) => {
  const {requests, failure} = await openAdmin(page);
  const save = page.locator("#admin-save");
  await expect(save).toBeHidden();
  await page.locator("[name=maxUsers]").fill("80");
  await page.locator("[data-admin-tab=settings]").focus();
  await page.keyboard.press("End");
  await expect(page.locator("[data-admin-tab=bots]")).toHaveAttribute("aria-selected","true");
  await page.locator("[name=musicBotName]").fill("Nova");
  await page.locator("[name=musicShowUploader]").check();
  await page.locator("select[name=managedModel]").selectOption("medium", {force:true});
  await page.locator("[data-admin-tab=metrics]").click();
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  await page.locator("[data-admin-tab=settings]").click();
  await expect(page.locator("[name=maxUsers]")).toHaveValue("80");
  await page.locator("[data-admin-tab=bots]").click();
  await expect(page.locator("[name=musicBotName]")).toHaveValue("Nova");
  await expect(page.locator("[name=musicShowUploader]")).toBeChecked();
  await expect(page.locator("[name=managedModel]")).toHaveValue("medium");
  failure.bots = true;
  await save.click();
  await expect(page.locator("[data-admin-save-error]")).toContainText("Уже сохранено");
  expect(requests.map(r => r.path)).toEqual(["settings","bots"]);
  expect(requests[0].data).toEqual({maxUsers:80});
  expect(requests[1].data).toMatchObject({musicBotName:"Nova",musicShowUploader:true,assistantModel:"medium",musicAutoSave:true});
  expect(requests[1].data).not.toHaveProperty("musicCacheAvailable");
  await expect(page.locator("[name=musicBotName]")).toHaveValue("Nova");
  failure.bots = false;
  await save.click();
  await expect(save).toBeHidden();
  expect(requests.map(r => r.path)).toEqual(["settings","bots","bots"]);
});

test("bot cards align related controls and keep both switches accessible when stacked", async ({page}) => {
  await page.setViewportSize({width:1277,height:828});
  await openAdmin(page, "en");
  await page.locator("[data-admin-tab=bots]").click();
  const bots = page.locator("#admin-bots-body");
  const assistant = bots.getByRole("checkbox", {name:"Chat assistant"});
  const music = bots.getByRole("checkbox", {name:"Music bot"});
  await expect(assistant).toBeChecked();
  await expect(music).toBeChecked();
  await expect(bots.locator("[name=managedModel]")).toHaveValue("small");
  const rows = [
    [".admin-bot-heading",".admin-bot-heading"],
    [".admin-field:has([name=assistantProvider])",".admin-field:has([name=musicBotName])"],
    [".admin-field:has([name=managedModel])",".admin-field:has([name=musicLibraryFolder])"],
    [".admin-model-status",".admin-field:has([name=musicSource])"],
    [".admin-bot-options",".admin-bot-options"],
  ];
  // Both columns move together while the tab opens. Measure them in one frame.
  const offsets = await bots.evaluate((el, pairs) => pairs.map(([left,right]) => {
    const a = el.querySelector(".admin-assistant " + left)!.getBoundingClientRect();
    const b = el.querySelector(".admin-library " + right)!.getBoundingClientRect();
    return a.height && b.height ? Math.abs(a.top - b.top) : Infinity;
  }), rows);
  expect(Math.max(...offsets)).toBeLessThan(1);
  await bots.getByRole("combobox",{name:"Search sources"}).click();
  await page.getByRole("option",{name:"Library and custom catalog"}).click();
  await expect(bots.locator("[name=musicCatalogUrl]")).toBeVisible();
  await page.setViewportSize({width:395,height:660});
  const chatCard = await bots.locator(".admin-assistant").boundingBox();
  const musicCard = await bots.locator(".admin-library").boundingBox();
  expect(musicCard!.y).toBeGreaterThan(chatCard!.y + chatCard!.height);
  expect(await bots.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  await assistant.press("Space");
  await expect(assistant).not.toBeChecked();
  await bots.locator(".admin-library h4 label").click();
  await expect(music).not.toBeChecked();
  await page.locator("[data-reset-changes=admin-save]").click();
  await expect(assistant).toBeChecked();
  await expect(music).toBeChecked();
  await expect(bots.locator("[name=musicCatalogUrl]")).toBeHidden();
});

test("music banner previews are local drafts until Save and survive a tab change", async ({page}, testInfo) => {
  await page.setViewportSize({width: 1334, height: 900});
  const {requests} = await openAdmin(page);
  const tab = page.locator("[data-admin-tab=bots]");
  const preview = page.locator("[data-banner-preview] .music-banner");
  const save = page.locator("#admin-save");
  const reset = page.locator("[data-reset-changes=admin-save]");
  await tab.click();
  await expect(page.locator("[name=musicBotBanner]")).toHaveCount(4);
  await expect(preview).toHaveAttribute("data-music-banner", "vinyl");
  await expect(page.locator(".admin-assistant [data-banner-preview] .assistant-banner")).toHaveCSS("background-image", /cirvo-valley.*\.webp/);
  await expect(page.locator(".admin-assistant .assistant-avatar")).toHaveCSS("background-image", /cirvo-avatar.*\.webp/);
  await page.locator(".admin-modal").screenshot({path:testInfo.outputPath("bot-controls.png"), animations: "disabled"});
  await page.getByRole("radio", {name: "Созвездие"}).check();
  await expect(preview).toHaveAttribute("data-music-banner", "spectrum");
  await page.getByRole("radio", {name: "Северное сияние"}).check();
  await expect(page.locator(".admin-assistant [data-banner-preview] .assistant-banner")).toHaveCSS("background-image", /cirvo-aurora.*\.webp/);
  await page.locator(".admin-modal").screenshot({path:testInfo.outputPath("bot-controls-aurora.png"), animations:"disabled"});
  await expect(page.locator(".admin-library [data-music-channel]")).toHaveCount(0);
  await reset.click();
  await expect(page.getByRole("radio", {name: "Обсерватория"})).toBeChecked();
  await expect(page.getByRole("radio", {name: "Долина"})).toBeChecked();
  await expect(preview).toHaveAttribute("data-music-banner","vinyl");
  await page.getByRole("radio", {name: "Солнечный ветер"}).check();
  await page.locator("[data-admin-tab=users]").click();
  await tab.click();
  await expect(preview).toHaveAttribute("data-music-banner", "wave");
  await expect(page.getByRole("radio", {name: "Солнечный ветер"})).toBeChecked();
  expect(requests).toEqual([]);
  await save.click();
  await expect(save).toBeHidden();
  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({path:"bots",data:{musicBotBanner:"wave",musicBotName:"Lyra"}});
  await page.locator("[data-admin-tab=settings]").click();
  await tab.click();
  await expect(page.getByRole("radio", {name: "Солнечный ветер"})).toBeChecked();
});

test("owner can stage, retry and independently reset all four bot images", async ({page}, testInfo) => {
  const {requests, failure} = await openAdmin(page, "en");
  let uploads = 0;
  const fixture = "src/assets/bots/lyra-clouds.webp";
  await page.route("**/api/v1/uploads", route => route.fulfill({ json: {id: "image-" + ++uploads} }));
  await page.route("**/api/v1/media/*", route => route.fulfill({path: fixture, contentType: "image/webp"}));
  const gallery = page.locator("#admin-bots-form");
  const tab = page.locator("[data-admin-tab=bots]");
  const save = page.locator("#admin-save");
  await tab.click();
  await expect(gallery.getByRole("button", {name: "Change avatar"})).toHaveCount(2);
  await expect(gallery.getByRole("button", {name: "Upload banner"})).toHaveCount(2);
  const keys = ["assistantAvatarMediaId", "assistantBannerMediaId", "musicBotAvatarMediaId", "musicBotBannerMediaId"];
  const choose = async (key: string) => {
    const picker = page.waitForEvent("filechooser", {timeout: 5000});
    await gallery.locator(`[data-art-upload="${key}"]`).click();
    await (await picker).setFiles(fixture);
    if (key.includes("Avatar")) await page.locator("dialog.avatar-crop .primary").click();
    await expect(gallery.locator(`[data-art-preview="${key}"],[data-banner-preview="${key}"]`).locator("img[data-profile-local]")).toBeVisible();
  };
  await choose(keys[1]!);
  await gallery.getByRole("radio", {name:"Northern Lights"}).check();
  await expect(gallery.locator("[data-profile-local]")).toHaveCount(0);
  await page.locator("[data-reset-changes=admin-save]").click();
  await expect(gallery.getByRole("radio", {name:"Valley"})).toBeChecked();
  for (const key of keys) await choose(key);
  await page.locator("[data-admin-tab=settings]").click();
  await tab.click();
  await expect(gallery.locator("[data-profile-local]")).toHaveCount(4);
  await expect(gallery.locator("input[type=radio]:checked")).toHaveCount(0);
  await gallery.locator(".admin-assistant .admin-bot-heading").screenshot({path:testInfo.outputPath("custom-art.png")});
  expect(uploads).toBe(0);
  expect(requests).toEqual([]);
  failure.bots = true;
  await save.click();
  await expect(page.locator("[data-admin-save-error]")).toBeVisible();
  await expect(gallery.locator("[data-profile-local]")).toHaveCount(4);
  expect(uploads).toBe(4);
  failure.bots = false;
  await save.click();
  await expect(save).toBeHidden();
  expect(uploads).toBe(4);
  await expect(gallery.locator("[data-banner-loaded]")).toHaveCount(4);
  expect(requests[1].data).not.toHaveProperty("images");
  for (const [i, key] of keys.entries()) {
    expect(requests[1].data?.[key]).toBe("image-" + (i + 1));
    await gallery.locator(`[data-art-reset="${key}"]`).click();
    await expect(gallery.locator("[data-banner-loaded]")).toHaveCount(3 - i);
    await save.click();
    await expect(save).toBeHidden();
    expect(requests.at(-1)?.data?.[key]).toBe("");
  }
  await expect(gallery.getByRole("radio", {name:"Valley"})).toBeChecked();
  await expect(gallery.getByRole("radio", {name:"Observatory"})).toBeChecked();
  expect(uploads).toBe(4);
});

test("cancelling a reduced or newly enabled quota cannot trigger attachment cleanup", async ({page}) => {
  const {requests} = await openAdmin(page);
  const quota = page.locator("[name=storageQuotaMb]");
  const save = page.locator("#admin-save");
  await quota.fill("0.0005");
  await save.click();
  await expect(page.locator(".dlg-body")).toContainText("вложения");
  await page.locator(".dlg-cancel").click();
  expect(requests).toHaveLength(0);
  await quota.fill("0");
  await save.click();
  await expect(save).toBeHidden();
  expect(requests).toEqual([{path:"settings", data:{storageQuotaBytes:0}}]);
  await quota.fill("512");
  await save.click();
  await expect(page.locator(".dlg-body")).toContainText("512 МБ");
  await page.locator(".dlg-cancel").click();
  await expect(quota).toHaveValue("512");
  expect(requests).toHaveLength(1);
});

test("hidden inputs, discard, close guard and old servers", async ({page}) => {
  const {requests, failure} = await openAdmin(page, "en", true);
  failure.list = true;
  await page.locator("[data-admin-tab=bots]").click();
  await expect(page.locator("[data-model-catalog-retry]")).toBeVisible();
  await expect(page.locator("[name=musicBotName]")).toHaveCount(0);
  await expect(page.locator("[name=musicBotBanner]")).toHaveCount(0);
  await expect(page.locator("[data-art-upload], [name=assistantBanner]")).toHaveCount(0);
  const source = page.locator("[name=musicSource]");
  await source.selectOption("custom", {force:true});
  const url = page.locator("[name=musicCatalogUrl]");
  await url.fill("not a URL");
  await source.selectOption("commons", {force:true});
  await expect(url).toBeDisabled();
  await page.locator("[name=assistantEnabled]").uncheck();
  await page.locator(".admin-modal .modal-close-btn").click();
  const guard = page.locator("dialog.settings-exit-dialog");
  await expect(guard).toBeVisible();
  await expect(guard.getByRole("button",{name:"Stay"})).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(guard.getByRole("button",{name:"Discard"})).toBeFocused();
  await guard.getByRole("button",{name:"Stay"}).click();
  await expect(page.locator(".admin-modal")).toBeVisible();
  await page.locator("#admin-save").click();
  await expect(page.locator("#admin-save")).toBeHidden();
  expect(requests[0].data).toMatchObject({assistantEnabled:false,assistantModel:"small",musicEnabled:true});
  expect(requests[0].data).not.toHaveProperty("musicAutoSave");
  await page.locator("[data-admin-tab=settings]").click();
  await page.locator("[name=maxUsers]").fill("2");
  await page.locator("[data-reset-changes=admin-save]").click();
  await expect(page.locator("[name=maxUsers]")).toHaveValue("70");
  await page.locator("[name=maxUsers]").fill("15");
  await page.locator(".admin-modal .modal-close-btn").click();
  await guard.getByRole("button",{name:"Discard"}).click();
  await expect(page.locator(".admin-modal")).toHaveCount(0);
  expect(requests).toHaveLength(1);
});

test("saving across tabs never discards an account draft when another section fails", async ({page}) => {
  const {requests, failure} = await openAdmin(page);
  await page.locator("[name=maxUsers]").fill("");
  await page.locator("[data-admin-tab=users]").click();
  await page.locator("#admin-create-toggle").click();
  const email = page.locator("#admin-create-user-form input[name=email]");
  await email.fill("new@example.test");
  const save = page.locator("#admin-save");
  await save.click();
  await expect(page.locator("[data-admin-save-error]")).toBeVisible();
  await expect(email).toHaveValue("new@example.test");
  expect(requests).toHaveLength(0);
  await page.locator("[data-reset-changes=admin-save]").click();
  await expect(email).toHaveValue("new@example.test");
  await page.locator("[data-admin-tab=bots]").click();
  await page.locator(".dlg-confirm").click();
  await page.locator("[name=musicBotName]").fill("Bright");
  await page.locator("[data-admin-tab=users]").click();
  await page.locator("#admin-create-toggle").click();
  await email.fill("next@example.test");
  failure.bots = true;
  await save.click();
  await expect(page.locator("[data-admin-save-error]")).toBeVisible();
  await expect(email).toHaveValue("next@example.test");
  failure.bots = false;
  await save.click();
  await expect(save).toBeHidden();
  await expect(email).toHaveValue("next@example.test");
  expect(requests.map(r => r.path)).toEqual(["bots","bots"]);
});

test("retention changes and account deletion require explicit decisions", async ({page}) => {
  const {requests} = await openAdmin(page);
  await page.locator("[name=messageRetentionDays]").fill("30");
  await page.locator("#admin-save").click();
  await expect(page.locator(".dlg-body")).toContainText("30");
  await page.locator(".dlg-cancel").click();
  await expect(page.locator("[name=messageRetentionDays]")).toHaveValue("30");
  await page.locator("[data-admin-tab=users]").click();
  await expect(page.locator("[data-user=root].admin-user-action")).toHaveCount(0);
  await page.locator("[data-action=delete][data-user=guest]").click();
  await expect(page.locator(".dlg-confirm")).toBeDisabled();
  await page.locator(".dlg-typed-input").fill("night_music");
  await expect(page.locator(".dlg-confirm")).toBeEnabled();
  await page.locator(".dlg-cancel").click();
  await page.locator("#admin-create-toggle").click();
  await page.locator("#admin-create-user-form input[name=email]").fill("new@example.test");
  await page.locator("[data-admin-tab=metrics]").click();
  await page.locator(".dlg-cancel").click();
  await expect(page.locator("#admin-create-user-form input[name=email]")).toHaveValue("new@example.test");
  expect(requests).toHaveLength(0);
});

test("user search and moderation keep the target visible with a long ban reason", async ({page}) => {
  await page.setViewportSize({width:995, height:680});
  await openAdmin(page, "en");
  const person = {id:"blocked", username:"test_user", displayName:"A".repeat(64), email:"someone.else@example.test",
    createdAt:"2026-03-19T13:41:00Z", bannedAt:"2026-03-19T14:41:00Z", bannedReason:"x".repeat(150)};
  let action = "";
  let search = "";
  await page.route(/\/server\/users\?/, route => {
    search = new URL(route.request().url()).searchParams.get("q") || "";
    return route.fulfill({json: {items:[person], total:1}});
  });
  await page.route("**/server/users/blocked/unban", route => {
    action = route.request().method();
    person.bannedAt = person.bannedReason = "";
    return route.fulfill({status:204});
  });
  const modal = page.locator(".admin-modal");
  await modal.getByRole("tab", {name:"Users"}).click();
  await modal.getByRole("searchbox").fill("someone.else");
  await expect.poll(() => search).toEqual("someone.else");
  await expect(modal.locator(".admin-ban-reason")).toContainText(person.bannedReason);
  const unban = modal.getByRole("button", {name:"Unban @test_user"});
  await expect(unban).toBeInViewport();
  expect(await modal.locator(".admin-user-actions").evaluate(x => x.scrollWidth-x.clientWidth)).toBeLessThanOrEqual(1);
  await unban.click();
  const ban = modal.getByRole("button", {name:"Ban @test_user", exact:true});
  await expect(ban).toBeVisible();
  expect(action).toBe("POST");
  await ban.press("Enter");
  await expect(page.locator(".dlg-title")).toContainText("@test_user");
  await page.locator(".dlg-cancel").click();
  await expect(modal.getByRole("searchbox")).toHaveValue("someone.else");
});

test("the keyboard can create a user, review a one-time password and dismiss it intentionally", async ({page}) => {
  await page.setViewportSize({width: 425, height: 640});
  await openAdmin(page, "en");
  let created: unknown;
  await page.route("**/server/users", route => {
    created = route.request().postDataJSON();
    return route.fulfill({json: {username: "guest_1", mustChangePassword: true, temporaryPassword: "demo-only"}});
  });
  const modal = page.locator(".admin-modal");
  await modal.getByRole("tab", {name: "Settings"}).press("ArrowRight");
  await expect(modal.getByRole("tab", {name: "Users"})).toBeFocused();
  await modal.locator("#admin-create-toggle").press("Enter");
  const form = modal.locator("#admin-create-user-form");
  await expect(form.locator("[name=email]")).toBeFocused();
  await form.locator("[name=email]").fill("guest@example.test");
  await form.locator("[name=username]").fill("guest_1");
  const change = form.locator("[name=mustChange]");
  await expect(change).toBeDisabled();
  await form.locator("[name=password]").fill("demo-only");
  await change.press("Space");
  await expect(change).not.toBeChecked();
  await form.locator("[name=password]").clear();
  await expect(change).toBeChecked();
  await expect(change).toBeDisabled();
  await form.locator("[type=submit]").press("Enter");
  await expect(modal.locator("#admin-temp-password-copy")).toBeFocused();
  expect(created).toMatchObject({email: "guest@example.test", username: "guest_1"});
  expect(created).not.toHaveProperty("password");
  expect(created).not.toHaveProperty("mustChangePassword");
  await modal.getByRole("tab", {name: "Metrics"}).press("Enter");
  await page.locator(".dlg-cancel").press("Enter");
  await expect(modal.locator("#admin-temp-password")).toBeVisible();
  await modal.locator("#admin-create-done").press("Enter");
  await expect(modal.locator("#admin-create-toggle")).toBeFocused();
  await expect(modal.locator("#admin-temp-password")).toHaveCount(0);
});

test("the dashboard separates file quota from the database, handles missing data and keeps the last snapshot on error", async ({page}) => {
  await page.setViewportSize({width: 860, height: 660});
  await openAdmin(page, "en");
  const metrics = {
    userCount: 12345, bannedUserCount: 2, workspaceCount: 14, channelCount: 123, messageCount: 123456789,
    activeSessions24h: 456, mediaObjectCount: 18, storageBytes: 3 * 1048576, databaseSizeBytes: 22 * 1048576,
    storageQuotaBytes: 4 * 1048576,
  };
  let unavailable = false;
  await page.route("**/server/metrics", route => unavailable
    ? route.fulfill({status: 503, json: {}})
    : route.fulfill({json: metrics}));
  const modal = page.locator(".admin-modal");
  await modal.getByRole("tab", {name: "Metrics"}).click();
  await expect(modal.locator(".admin-metric-grid dd")).toHaveText(["12,345", "456", "2"]);
  await expect(modal.locator(".admin-content-stats dt")).toHaveText(["Servers", "Channels", "Messages"]);
  await expect(modal.locator(".admin-content-stats dd")).toHaveText(["14", "123", "123,456,789"]);
  await expect(modal.locator(".admin-storage-other dd")).toHaveText(["22 MB", "No data"]);
  const usage = modal.getByRole("meter", {name: "File storage used"});
  const refresh = modal.getByRole("button", {name: "Refresh"});
  await expect(usage).toHaveAttribute("aria-valuenow", "75");
  await expect(usage).toHaveAttribute("aria-valuetext", /3\sMB of 4\sMB · 75%/);
  metrics.storageBytes = 5 * 1048576;
  await refresh.press("Enter");
  await expect(usage).toHaveAttribute("aria-valuenow", "100");
  await expect(usage).toHaveAttribute("aria-valuetext", /125%/);
  await expect(refresh).toBeFocused();
  unavailable = true;
  await refresh.click();
  await expect(modal.getByRole("alert")).toBeVisible();
  await expect(usage).toHaveAttribute("aria-valuetext", /125%/);
  unavailable = false;
  metrics.storageQuotaBytes = 0;
  await modal.locator("[data-admin-retry]").click();
  await expect(modal.getByRole("alert")).toHaveCount(0);
  await expect(usage).toHaveCount(0);
  await expect(modal.locator(".admin-usage")).toContainText("No quota");
  await expect(modal.locator(".admin-usage")).toContainText("5 MB");
  await expect(modal.getByRole("tablist")).toHaveAttribute("aria-orientation", "horizontal");
  await page.setViewportSize({width: 425, height: 660});
  await expect(modal.getByRole("tablist")).toHaveAttribute("aria-orientation", "horizontal");
  await expect(modal.getByRole("tab", {name: "Metrics"})).toHaveAttribute("data-tooltip", "Metrics");
  expect(await modal.locator(".admin-body").evaluate(x => x.scrollWidth-x.clientWidth)).toBeLessThanOrEqual(1);
});

test("maintenance keeps an explicit cleanup confirmation and reports connectivity failures without losing the draft", async ({page}) => {
  await page.setViewportSize({width: 380, height: 650});
  await openAdmin(page);
  let sweeps = 0;
  await page.route("**/server/retention/run", route => {
    sweeps++;
    return route.fulfill({json: {messagesDeleted: 8, mediaDeleted: 2, bytesFreed: 1048576}});
  });
  await page.route("**/media/config", route => route.fulfill({status: 503, json: {}}));
  const modal = page.locator(".admin-modal");
  await modal.locator("[name=maxUsers]").fill("79");
  await modal.getByRole("tab", {name: "Метрики"}).click();
  const cleanup = modal.locator("#admin-retention-run");
  await modal.locator("#admin-ice-check").click();
  await expect(modal.locator(".ice-check-panel .fail")).toBeVisible();
  await cleanup.click();
  await page.locator(".dlg-cancel").click();
  expect(sweeps).toBe(0);
  await cleanup.click();
  await page.locator(".dlg-confirm").click();
  await expect(modal.locator(".admin-retention-result")).toContainText("Удалено сообщений — 8, файлов — 2. Освобождено 1 МБ.");
  expect(sweeps).toBe(1);
  await expect(modal.locator(".ice-check-panel .fail")).toBeVisible();
  await expect(modal.locator("#admin-save")).toBeInViewport();
  expect(await modal.locator(".admin-body").evaluate(x => x.scrollWidth-x.clientWidth)).toBeLessThanOrEqual(1);
  await modal.getByRole("tab", {name: "Настройки"}).click();
  await expect(modal.locator("[name=maxUsers]")).toHaveValue("79");
});

for (const [width, locale] of [[420,"ru"], [1280,"en"]] as const) {
  test(`admin navigation and layout at ${width}px, ${locale}`, async ({page}) => {
    await page.setViewportSize({width,height:720});
    await openAdmin(page, locale);
    const modal = page.locator(".admin-modal");
    const initial = await modal.boundingBox();
    for (const [section, ready] of [["settings","[name=maxUsers]"],["users",".admin-users-table"],
      ["metrics",".admin-metric-grid"],["bots","[name=musicBotName]"]]) {
      await page.locator(`[data-admin-tab=${section}]`).click();
      await expect(modal.locator(ready)).toBeVisible();
      expect(await modal.boundingBox()).toEqual(initial);
      expect(await modal.locator(".admin-body").evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
      const text = await modal.innerText();
      expect(text).not.toMatch(/(?:admin|common|music)\.[a-z]/);
      if (locale === "en") expect(text).not.toMatch(/[а-яё]/i);
    }
    await page.locator("[name=musicBotName]").fill("Muse");
    await expect(page.locator("#admin-save")).toBeInViewport();
  });
}
