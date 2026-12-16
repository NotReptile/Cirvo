import { expect, test } from "@playwright/test";

test("assistant phases are scoped to one conversation and the reply uses safe Markdown blocks", async ({ page }) => {
  let enabled = true;
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith("/assistant/status") ? { enabled, state: "ready" }
      : path.endsWith("/capabilities") ? { actions: ["message.write", "message.mention"] } : { items: [] } });
  });
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    const state = qa.state();
    state.channels = [...state.channels, { ...state.channels[0], id: "qa-other", name: "Другой канал" }];
    qa.render();
  });
  await expect(page.locator("#composer-assistant")).toBeVisible();
  const draft = page.locator("#send-form textarea");
  await draft.fill("@assistant: ответь @qa_user_1. Адрес test@qa_user_2, @unknown.");
  await expect(page.locator(".composer-mention")).toHaveText(["@assistant:", "@qa_user_1"]);
  const iconCenters = await page.locator(".composer-actions svg").evaluateAll(icons =>
    icons.map(icon => {
      const { x, y, width, height } = icon.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }));
  expect(iconCenters).toHaveLength(3);
  expect(Math.abs(iconCenters[0].y - iconCenters[1].y)).toBeLessThan(1);
  expect(Math.abs(iconCenters[1].y - iconCenters[2].y)).toBeLessThan(1);
  expect(Math.abs((iconCenters[1].x - iconCenters[0].x) - (iconCenters[2].x - iconCenters[1].x))).toBeLessThanOrEqual(2);
  await draft.fill("");
  const typing = page.locator("#typing-line");
  const emit = (event: object) => page.evaluate((value) => (window as any).__CIRVO_QA__.event(value), event);
  const phase = (value: string, channelId = "qa-chat", workspaceId = "qa-ws", requestId = "qa-request") => emit({
    event: "assistant.activity", workspaceId, channelId, payload: { phase: value, requestId },
  });
  for (const userId of ["qa-user-1", "qa-user-2", "qa-me"]) {
    await emit({ event: "typing.start", payload: { userId, channelId: "qa-chat" } });
  }
  await expect(typing).toHaveText("Участник 1 и Участник 2 печатают…");
  await phase("loading", "qa-chat", "qa-other-ws");
  await expect(typing).not.toContainText("Ассистент");
  await phase("loading", "qa-other");
  await expect(typing).not.toContainText("Ассистент");
  await phase("loading");
  await expect(typing.locator(".typing-people")).toHaveText("Участник 1 и Участник 2 печатают…");
  await expect(typing.locator(".typing-assistant")).toHaveText("Ассистент загружает модель…");
  await phase("answering");
  await expect(typing).toContainText("Ассистент готовит ответ…");
  await expect(page.locator(".assistant-message")).toHaveCount(0);

  await page.locator('[data-ch="qa-other"]').click();
  await expect(typing).toHaveText("Ассистент загружает модель…");
  await phase("done", "qa-other");
  await expect(typing).toBeEmpty();
  await page.locator('[data-ch="qa-chat"]').click();
  await expect(typing).toContainText("Ассистент готовит ответ…");

  const createdAt = "2026-10-01T12:06:00Z";
  await emit({ event: "message.created", workspaceId: "qa-ws", channelId: "qa-chat", payload: {
    id: "qa-request", channelId: "qa-chat", authorId: "qa-user-1", kind: "user", body: "@assistant: вопрос", createdAt,
  } });
  await expect(typing.locator(".typing-people")).toHaveText("Участник 2 печатает…");
  await expect(typing.locator(".typing-assistant")).toHaveText("Ассистент готовит ответ…");
  const longReply = "Отключите вспышку. ".repeat(500) + "КОНЕЦ-16";
  await emit({ event: "message.created", workspaceId: "qa-ws", channelId: "qa-chat", payload: {
    id: "qa-answer", channelId: "qa-chat", authorId: "assistant", kind: "bot_assistant", createdAt,
    replyTo: { messageId: "qa-request", authorId: "qa-user-1", body: "вопрос" },
    body: "### **Результат**\n\n- первый\n- второй\n---\n3. третий\n4. четвёртый\n\nдефис --- в тексте и `---` в коде\n<img src=x onerror=alert(1)>\n```html\n---\n<script>test()</script>\n```\n" + longReply,
  } });
  const answer = page.locator(".assistant-message");
  await expect(answer.locator("h3 strong")).toHaveText("Результат");
  await expect(answer.locator("ul li")).toHaveText(["первый", "второй"]);
  await expect(answer.locator('ol[start="3"] li')).toHaveText(["третий", "четвёртый"]);
  await expect(answer.getByRole("separator")).toHaveCount(1);
  await expect(answer.locator(".assistant-message-body > ul + hr:has(+ ol)")).toBeVisible();
  await expect(answer.locator(".assistant-message-body p").first()).toContainText("дефис --- в тексте и --- в коде");
  await expect(answer.locator(".assistant-message-body p").last()).toHaveText(longReply);
  await expect(answer.locator("p .md-code")).toHaveText("---");
  await expect(answer.locator(".message-body img, .message-body script")).toHaveCount(0);
  await expect(answer.locator(".md-code-panel code")).toHaveText("--- <script>test()</script>");
  await expect(typing).not.toContainText("Ассистент");

  await page.clock.install();
  await phase("answering", "qa-chat", "qa-ws", "warm-request");
  await expect(typing).toContainText("Ассистент готовит ответ…");
  await expect(typing).not.toContainText("загружает");
  await page.clock.fastForward(1_920_000);
  await expect(typing).toHaveText("Ассистент готовит ответ…");
  await phase("timeout", "qa-chat", "qa-ws", "warm-request");
  await expect(typing).toContainText("Ассистент не успел ответить");
  await page.clock.fastForward(8_500);
  await expect(typing).not.toContainText("Ассистент");

  enabled = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator("#composer-assistant")).toBeHidden();
  await answer.locator(".assistant-avatar").click();
  await expect(page.locator(".assistant-profile [data-assistant-state]")).toHaveText("Отключён");
});

test("the activity line follows the English interface language", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cirvo:locale", "en"));
  await page.route("**/api/**", (route) => route.fulfill({ json: route.request().url().endsWith("/assistant/status")
    ? { enabled: true, state: "ready" } : { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(5));
  await expect(page.locator("#composer-assistant")).toBeVisible();
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "typing.start", payload: { channelId: "qa-chat", userId: "qa-user-1" } });
    qa.event({ event: "assistant.activity", workspaceId: "qa-ws", channelId: "qa-chat",
      payload: { requestId: "qa-request", phase: "answering" } });
  });
  await expect(page.locator(".typing-people")).toHaveText("Участник 1 is typing…");
  await expect(page.locator(".typing-assistant")).toHaveText("Assistant is preparing a reply…");
});

test("the assistant ridge follows the selected landscape without obscuring text or message actions", async ({ page }, info) => {
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
  await page.route("**/assistant/status", r => r.fulfill({ json: { enabled: true, state: "ready", assistantBanner: "valley" } }));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(1);
    const request = qa.state().messages[0];
    request.body = "Почему в сумерках горы кажутся синими?";
    qa.state().messages.push({
      id: "mountains", channelId: "qa-chat", authorId: "assistant", kind: "bot_assistant",
      replyTo: { messageId: request.id, authorId: request.authorId, body: request.body },
      body: "Чем дальше горы, тем больше воздуха между ними и наблюдателем. Воздух рассеивает синий свет сильнее красного, и дальние склоны кажутся **холоднее и светлее**.",
      createdAt: "2026-10-01T12:06:00Z",
    });
    qa.render();
  });
  const message = page.locator('.message[data-id="mountains"]');
  const card = message.locator(".assistant-message-card");
  await expect(card).toBeVisible();
  const ridge = () => card.evaluate(el => getComputedStyle(el, "::before").backgroundImage);
  await expect.poll(ridge).toContain("cirvo-valley");
  for (const [theme, preset] of [["dark", "valley"], ["horizon", "aurora"], ["light", "valley"]]) {
    await page.evaluate(async ({theme, preset}) => {
      const art = "/src/app/ui/botArtwork.ts", appearance = "/src/app/appearance.ts";
      (await import(appearance)).updateAppearance({ theme, useThemeWallpaper: true });
      (await import(art)).setBotArtwork("assistant", undefined, undefined, preset);
    }, {theme, preset});
    await expect.poll(ridge).toContain("cirvo-" + preset);
    await expect(card.locator(".author")).toBeVisible();
    await expect(card.locator(".message-body strong")).toHaveText("холоднее и светлее");
    const box = await card.evaluate(el => ({
      imageBottom: parseFloat(getComputedStyle(el, "::before").height),
      textTop: el.querySelector(".message-body")!.getBoundingClientRect().top - el.getBoundingClientRect().top,
    }));
    expect(box.imageBottom).toBeLessThan(box.textTop);
    await message.screenshot({path: info.outputPath("answer-" + theme + ".png"), animations:"disabled"});
  }
  await page.setViewportSize({width:800, height:610});
  await expect.poll(() => card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await message.screenshot({path: info.outputPath("answer-narrow.png"), animations:"disabled"});
  await message.hover();
  await expect(message.locator(".message-actions").first()).toBeVisible();
  await card.locator(".author").click();
  await expect(page.locator(".assistant-profile")).toBeVisible();
});

test("assistant profiles from message avatar and name follow their anchor without blocking the chat", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const peopleRequests: string[] = [];
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.includes("/users/assistant")) peopleRequests.push(path);
    return route.fulfill({ json: path.endsWith("/assistant/status") ? { enabled: true, state: "ready" } : { items: [] } });
  });
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(45);
    qa.state().messages.splice(18, 0, {
      id: "qa-profile-answer", channelId: "qa-chat", authorId: "assistant", kind: "bot_assistant",
      body: "Проверяем карточку профиля.", createdAt: "2026-10-01T12:09:10Z",
    });
    qa.render();
  });
  const message = page.locator('.message[data-id="qa-profile-answer"]');
  const avatar = message.locator(".assistant-avatar");
  const author = message.locator(".profile-name-button");
  const popup = page.locator(".user-profile-popup.assistant-profile");
  const close = popup.getByRole("button", { name: "Закрыть" });
  const composer = page.locator("#send-form textarea[name=body]");
  await message.evaluate(node => {
    const scroller = node.closest<HTMLElement>("#message-list")!;
    scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 100;
  });
  await avatar.focus();
  await page.keyboard.press("Enter");
  await expect(close).toBeFocused();
  await expect(popup).not.toHaveAttribute("aria-modal", "true");
  await expect(avatar).toHaveCSS("background-image", /cirvo-avatar.*\.webp/);
  await expect(popup.locator(".assistant-banner")).toHaveCSS("background-image", /cirvo-valley.*\.webp/);
  await popup.screenshot({path:testInfo.outputPath("cirvo-valley.png"), animations:"disabled"});
  const art: Record<string, string> = {assistantAvatarMediaId:"assistant-icon", assistantBannerMediaId:"assistant-cover"};
  await page.route("**/api/v1/server/assistant/status", route => route.fulfill({ json:{...art, enabled:true, state:"ready"} }));
  await page.route("**/api/v1/media/*", route => route.fulfill({path:"src/assets/bots/lyra-clouds.webp", contentType:"image/webp"}));
  const refresh = () => page.evaluate(async () => {
    const mod = "/src/app/ui/assistantProfile.ts";
    await (await import(mod)).refreshAssistant();
  });
  await refresh();
  await expect(avatar).toHaveCSS("background-image", /blob:/);
  await expect(popup.locator(".assistant-avatar")).toHaveAttribute("data-banner-loaded","assistant-icon");
  await expect(popup.locator(".assistant-banner")).toHaveAttribute("data-banner-loaded","assistant-cover");
  delete art.assistantBannerMediaId;
  delete art.assistantAvatarMediaId;
  art.assistantBanner = "aurora";
  await refresh();
  await expect(avatar).toHaveCSS("background-image", /cirvo-avatar.*\.webp/);
  await expect(popup.locator(".assistant-banner")).toHaveCSS("background-image", /cirvo-aurora.*\.webp/);
  await popup.screenshot({path:testInfo.outputPath("cirvo-aurora.png"), animations:"disabled"});
  await expect(page.locator(".modal-backdrop")).toHaveCount(0);
  const avatarBox = (await avatar.boundingBox())!;
  const popupBox = (await popup.boundingBox())!;
  expect(avatarBox.y).toBeGreaterThan(100);
  expect(popupBox.x).toBeCloseTo(avatarBox.x);
  expect(popupBox.y).toBeGreaterThan(avatarBox.y + avatarBox.height);

  await page.locator("#message-list").evaluate(el => { el.scrollTop += 32; });
  await expect.poll(async () => (await popup.boundingBox())!.y).toBeCloseTo(popupBox.y - 32);
  await page.setViewportSize({ width: 600, height: 480 });
  await expect.poll(async () => {
    const { x, y, width, height } = (await popup.boundingBox())!;
    return x >= 7 && y >= 7 && x + width <= 593 && y + height <= 473;
  }).toBe(true);
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect(avatar).toBeFocused();

  await author.click();
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).not.toBeFocused();
  await composer.click();
  await expect(popup).toHaveCount(0);
  await expect(composer).toBeFocused();
  await composer.fill("Черновик доступен после закрытия карточки");
  expect(peopleRequests).toEqual([]);
});
