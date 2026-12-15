import { expect, test } from "@playwright/test";

test("the editor previews the published card and one Save writes only changed sections", async ({ page }) => {
  const account = {
    displayName: "Тестировщик",
    avatarMediaId: "fixture-avatar",
    bannerMediaId: "fixture-banner",
    bannerColor: "#644a98",
    profileTheme: "#182b46,#397d94",
    nameGradient: "#78d8ef,#bac5ff",
    badgeEmoji: "⭐",
    badgeLabel: "Экспедиция",
    avatarDecoration: "frost",
    profileEffect: "aurora",
    bio: "Готов к **полёту**",
  };
  const pixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/l8AAAAASUVORK5CYII=",
    "base64",
  );
  await page.route(/\/media\/fixture-(?:avatar|banner)$/, route => route.fulfill({ body: pixel, contentType: "image/png" }));
  await page.route("**/api/v1/users/me/banner", route => route.fulfill({ json: { bannerColor: account.bannerColor } }));
  const styling: Record<string, string>[] = [];
  const writes: unknown[] = [];
  await page.route("**/api/v1/users/me", route => {
    if (route.request().method() === "PUT") styling.push(route.request().postDataJSON());
    return route.fulfill({ json: {
      id: "qa-me", username: "qa_me", email: "qa@example.test", ...account, ...styling.at(-1),
    } });
  });
  await page.route("**/api/v1/users/me/widgets", route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    return route.fulfill({ json: { items: body.widgets } });
  });
  await page.evaluate(fixture => {
    const qa = (window as any).__CIRVO_QA__;
    Object.assign(qa.state().me, fixture);
    qa.render();
  }, account);
  await page.locator("#open-self-profile").click();
  const published = page.locator(".user-profile-popup");
  const previews = async (card: typeof published) => {
    const banner = card.locator(".user-profile-banner");
    const avatar = card.locator(".user-profile-avatar");
    await expect(banner).toHaveAttribute("data-banner-loaded", "fixture-banner");
    await expect(avatar.locator("img")).toBeAttached();
    return {
      hasBannerImage: await banner.evaluate(el => getComputedStyle(el).backgroundImage.startsWith('url("blob:')),
      effect: await banner.locator(".profile-effect").getAttribute("class"),
      avatar: await avatar.getAttribute("class"),
      name: await card.locator(".user-profile-name > span:first-child").getAttribute("style"),
      theme: await card.locator(".user-profile-card").getAttribute("style"),
      badge: await card.locator(".profile-badge").textContent(),
      badgeLabel: await card.locator(".profile-badge").getAttribute("data-tooltip"),
      bio: await card.locator(".user-profile-bio").innerHTML(),
    };
  };
  const original = await previews(published);
  await page.locator("[data-self-profile-edit]").click();
  const editor = page.locator("#profile-editor-preview");
  expect(await previews(editor)).toEqual(original);
  const photo = await editor.locator(".user-profile-avatar img").elementHandle();
  await page.locator('[data-style-preset="sunset"]').click();
  await expect(editor.locator(".user-profile-avatar")).toHaveClass(/avatar-deco-ember/);
  expect(await photo!.evaluate(el => el.isConnected)).toBe(true);
  await page.locator("#profile-reset").click();
  expect(await previews(editor)).toEqual(original);
  const banner = editor.locator(".user-profile-banner");
  await page.locator("#profile-banner-remove").click();
  await expect(banner).toHaveCSS("background-color", "rgb(100, 74, 152)");
  await expect(banner).not.toHaveAttribute("data-banner-media", /./);
  await page.locator("#profile-banner-color-input + button").click();
  const colorPicker = page.locator(".cirvo-color-picker");
  await colorPicker.getByLabel("HEX").fill("#256677");
  await colorPicker.getByRole("button", { name: "Применить" }).click();
  await expect(banner).toHaveCSS("background-color", "rgb(37, 102, 119)");
  await page.locator("#profile-reset").click();
  expect(await previews(editor)).toEqual(original);

  await page.locator("#ps-badge-picker").click();
  const emoji = page.locator("#cirvo-emoji-picker .ep-card");
  await expect(emoji).toBeVisible();
  await emoji.locator(".ep-search").fill("сердце");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest(".ep-card"))).toBe(true);
  await emoji.locator('.ep-emoji[data-emoji="❤️"]').click();
  await expect(editor.locator(".profile-badge")).toHaveText("❤️");
  await page.locator("#ps-badge-emoji").fill("🚀");
  await page.locator("#ps-badge-label").fill("К пилотированию");
  await expect(editor.locator(".profile-badge")).toHaveText("🚀");
  await expect(editor.locator(".profile-badge")).toHaveAttribute("data-tooltip", "К пилотированию");
  await page.locator("#profile-save").click();
  await expect(page.locator(".profile-save-feedback")).toHaveText("Профиль сохранён");
  expect(styling.at(-1)).toMatchObject({ badgeEmoji: "🚀", badgeLabel: "К пилотированию" });
  expect(writes).toHaveLength(0);

  await page.locator("#pw-add").click();
  await page.locator("[data-widget-label='0']").fill("Портфолио");
  await page.locator("[data-widget-url='0']").fill("https://example.com");
  await page.locator("#profile-save").click();
  await expect(page.locator(".profile-save-feedback")).toHaveText("Профиль сохранён");
  expect(styling).toHaveLength(1);
  expect(writes).toHaveLength(1);
});

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(20);
    qa.state().me.presenceMode = "dnd";
    qa.state().me.customStatus = "Проверяем интерфейс";
    qa.render();
  });
});

test("self mini-profile opens above the strip, shares status and enters profile settings", async ({ page }) => {
  await page.locator("#open-self-profile").click();
  const profile = page.locator(".user-profile-popup");
  await expect(profile).toBeVisible();
  await expect(profile.locator(".user-profile-name")).toContainText("Тестировщик");
  await expect(profile.locator("#open-status")).toContainText("Не беспокоить");
  await expect(profile.locator(".user-profile-status")).toHaveText("Проверяем интерфейс");
  for (const size of [{ width: 1280, height: 800 }, { width: 800, height: 600 }]) {
    await page.setViewportSize(size);
    await expect.poll(async () => { const bounds = await profile.boundingBox(); return bounds!.y + bounds!.height; }).toBeLessThanOrEqual(size.height - 7);
    const box = await profile.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(7);
    expect(box!.y).toBeGreaterThanOrEqual(7);
    expect(box!.x + box!.width).toBeLessThanOrEqual(size.width - 7);
    expect(box!.y + box!.height).toBeLessThanOrEqual(size.height - 7);
  }
  await profile.locator("#open-status").click();
  await expect(page.locator(".status-menu")).toBeVisible();
  const box = await page.locator(".status-menu").boundingBox();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".status-menu")).toHaveCount(0);
  await profile.locator("[data-self-profile-edit]").click();
  await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.state().modal)).toBe("settings");
  await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.state().settings.tab)).toBe("profile");
});

test("member mini-profile follows live presence and dismisses without losing composer draft", async ({ page }) => {
  await page.locator("#send-form textarea[name=body]").fill("Черновик сообщения");
  await page.locator('[data-member-user="qa-user-0"]').click();
  const profile = page.locator(".user-profile-popup");
  await expect(profile).toBeVisible();
  await page.evaluate(() => (window as any).__CIRVO_QA__.event({ event: "presence.updated",
    payload: { userId: "qa-user-0", mode: "idle", customStatus: "Отошёл" } }));
  await expect(profile.locator(".user-profile-presence")).toContainText("Неактивен");
  await expect(profile.locator(".user-profile-status")).toHaveText("Отошёл");
  await profile.locator(".user-profile-close").click();
  await expect(profile).toHaveCount(0);
  await expect(page.locator('[data-member-user="qa-user-0"]')).toBeFocused();
  await expect(page.locator("#send-form textarea[name=body]")).toHaveValue("Черновик сообщения");
});

test("quick messages stay in the profile and a private note can be edited and removed", async ({page}) => {
  let note = "Знакомы по голосовому";
  await page.route("**/api/v1/users/qa-user-0/note", (route) => {
    if (route.request().method() === "PUT") note = route.request().postDataJSON().note;
    return route.fulfill({json: {note}});
  });
  await page.route("**/api/v1/dm", (route) => route.fulfill({json: {
    channelId: "qa-dm", peer: {userId: "qa-user-0", username: "qa_user_0"},
  }}));
  const sent: string[] = [];
  await page.route("**/api/v1/channels/qa-dm/messages", (route) => {
    const body = route.request().postDataJSON().body;
    sent.push(body);
    return route.fulfill({status: 201, json: {id: "qa-quick", body, channelId: "qa-dm"}});
  });
  await page.locator('[data-member-user="qa-user-0"]').click();
  const profile = page.locator(".user-profile-popup");
  const message = profile.getByRole("textbox", {name: "Личное сообщение"});
  await message.fill("Быстрое сообщение");
  await message.press("Enter");
  await expect(profile.getByText("Сообщение отправлено")).toBeVisible();
  await expect(message).toHaveValue("");
  expect(sent).toEqual(["Быстрое сообщение"]);
  const trigger = profile.locator("[data-profile-note-toggle]");
  await expect(trigger).toHaveAttribute("data-tooltip", note);
  await trigger.hover();
  await expect(page.getByRole("tooltip")).toHaveText(note);
  const compactHeight = (await profile.boundingBox())!.height;
  await trigger.click();
  await profile.getByRole("textbox", {name: "Личная заметка", exact: true}).fill("Новая заметка");
  expect((await profile.boundingBox())!.height).toBe(compactHeight);
  await profile.getByRole("button", {name: "Сохранить", exact: true}).click();
  await expect(trigger).toHaveAttribute("data-tooltip", "Новая заметка");
  await profile.locator(".user-profile-username").hover();
  await trigger.hover();
  await expect(page.getByRole("tooltip")).toHaveText("Новая заметка");
  await trigger.click();
  await profile.getByRole("button", {name: "Удалить заметку", exact: true}).click();
  await expect(trigger).toHaveAttribute("data-tooltip", /Добавить заметку/);
  expect(note).toBe("");
});

test("message authors open the same anchored mini-profile by keyboard", async ({ page }) => {
  const author = page.locator('.message .profile-name-button').first();
  await author.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".user-profile-popup")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".user-profile-popup")).toHaveCount(0);
  await expect(author).toBeFocused();
});

test("late profile responses cannot repopulate a dismissed mini-profile", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/users/qa-user-0", async route => {
    await pending;
    await route.fulfill({ json: { id: "qa-user-0", username: "stale", bio: "Delayed profile" } });
  });
  await page.locator('[data-member-user="qa-user-0"]').click();
  await page.locator(".user-profile-close").click();
  const response = page.waitForResponse(response => response.url().endsWith("/api/v1/users/qa-user-0"));
  release();
  await (await response).finished();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  await expect(page.locator(".user-profile-popup")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.state().userProfileData)).toBeNull();
});

test("quick messages, note actions and profile tooltips use the selected language", async ({page}) => {
  await page.locator("#open-profile").click();
  await page.locator('[data-settings-tab="language"]').click();
  await page.locator("#settings-locale").selectOption("en");
  await page.locator(".settings-close").click();
  await page.locator('[data-member-user="qa-user-0"]').click();
  const profile = page.locator(".user-profile-popup");
  await expect(profile.getByRole("textbox", {name: "Direct message"})).toHaveAttribute("placeholder", /^Message @/);
  const note = profile.getByRole("button", {name: "Private note"});
  await expect(note).toHaveAttribute("data-tooltip", "Add a private note");
  await note.click();
  await expect(profile.getByRole("textbox", {name: "Private note"})).toHaveAttribute("placeholder", "Write a note…");
  await expect(profile.getByRole("button", {name: "Save", exact: true})).toBeVisible();
});
