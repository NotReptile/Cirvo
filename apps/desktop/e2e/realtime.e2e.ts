import { expect, test } from "@playwright/test";

test("startup and workspace changes do not strand realtime events in the snapshot buffer", async ({ page }) => {
  const createdAt = "2026-10-01T12:00:00Z";
  const actions = ["channel.view", "message.write"];
  const me = { id: "qa-me", username: "qa_me", displayName: "Тестировщик" };
  const workspace = { id: "qa-ws", slug: "qa", name: "Проверка", ownerId: me.id, role: "owner", createdAt };
  const channel = { id: "qa-chat", workspaceId: workspace.id, kind: "text", name: "общий", isPrivate: false, position: 0, createdAt, actions };
  const secondWorkspace = { ...workspace, id: "qa-other-ws", name: "Другой воркспейс" };
  const secondChannel = { ...channel, id: "qa-other-chat", workspaceId: secondWorkspace.id, name: "другой канал" };

  await page.route("**/api/**", (route) => route.fulfill({ json: { items: [], registrationOpen: true } }));
  await page.route("**/api/v1/auth/login", (route) => route.fulfill({ json: {
    user: me, accessToken: "qa-access", refreshToken: "qa-refresh",
    accessExpiresAt: "2999-01-01T00:00:00Z", sessionId: "qa-session",
  } }));
  await page.route("**/api/v1/users/me", (route) => route.fulfill({ json: me }));
  await page.route("**/api/v1/realtime/ticket", (route) => route.fulfill({ json: { ticket: "qa-ticket" } }));
  await page.route("**/capabilities", (route) => route.fulfill({ json: { actions } }));

  let connect!: (send: (event: unknown) => void) => void;
  const socket = new Promise<(event: unknown) => void>((resolve) => { connect = resolve; });
  await page.routeWebSocket("**/ws?*", (ws) => connect((event) => ws.send(JSON.stringify(event))));
  let finishBootstrap!: () => void;
  const bootstrapFinished = new Promise<void>((resolve) => { finishBootstrap = resolve; });
  let startSnapshot!: () => void;
  const snapshotStarted = new Promise<void>((resolve) => { startSnapshot = resolve; });
  let releaseReconnection!: () => void;
  const reconnectionReleased = new Promise<void>((resolve) => { releaseReconnection = resolve; });
  let workspaceLoads = 0;
  await page.route("**/api/v1/workspaces", async (route) => {
    const load = ++workspaceLoads;
    if (load === 1) {
      (await socket)({ version: 2, event: "sync.required", payload: { reason: "missing_cursor", cursor: 15 } });
      await snapshotStarted;
    } else if (load === 2) {
      startSnapshot();
      await bootstrapFinished;
    } else if (load === 3) {
      await reconnectionReleased;
    }
    await route.fulfill({ json: { items: [workspace, secondWorkspace] } });
  });
  await page.route("**/qa-ws/channels", (route) => route.fulfill({ json: { items: [channel] } }));
  await page.route("**/qa-other-ws/channels", (route) => route.fulfill({ json: { items: [secondChannel] } }));
  await page.route("**/api/v1/notifications?unread=1&limit=100", async (route) => {
    finishBootstrap();
    await route.fulfill({ json: { items: [] } });
  });

  await page.goto("/");
  await page.locator('#auth-form input[name="login"]').fill("qa_me");
  await page.locator('#auth-form input[name="password"]').fill("qa-password");
  await page.locator('#auth-form button[type="submit"]').click();
  await expect(page.locator("#send-form textarea[name=body]")).toBeEnabled();

  (await socket)({
    version: 2, seq: 16, event: "message.created", channelId: channel.id,
    payload: { id: "qa-live-message", channelId: channel.id, authorId: "qa-peer", body: "Доставлено через WebSocket", createdAt },
  });
  await expect(page.locator('.message[data-id="qa-live-message"]')).toBeVisible();
  const cursor = () => page.evaluate(() => {
    const key = Object.keys(localStorage).find((key) => key.startsWith("cirvo:realtime-cursor:"));
    return key ? localStorage.getItem(key) : null;
  });
  await expect.poll(cursor).toBe("16");

  const snapshotRequested = page.waitForRequest("**/api/v1/workspaces");
  (await socket)({ version: 2, event: "sync.required", payload: { reason: "cursor_expired", cursor: 16 } });
  await snapshotRequested;
  await page.locator("[data-ws=qa-other-ws]").click();
  await expect(page.locator(".channel-header-name")).toHaveText(secondChannel.name);
  (await socket)({
    version: 2, seq: 17, event: "message.created", channelId: secondChannel.id,
    payload: { id: "qa-buffered-message", channelId: secondChannel.id, authorId: "qa-peer", body: "Пришло при смене воркспейса", createdAt },
  });
  releaseReconnection();
  await expect(page.locator('.message[data-id="qa-buffered-message"]')).toBeVisible();
  await expect(page.locator(".channel-header-name")).toHaveText(secondChannel.name);
  await expect.poll(cursor).toBe("17");
});

test("a delayed channel history page does not erase or roll back live message events", async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  const channelId = "qa-history-race";
  await page.evaluate(id => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    const channels = qa.state().channels;
    qa.state().channels = [...channels, { ...channels[0], id, name: "История с задержкой" }];
    qa.render();
  }, channelId);
  const message = (id: string, second: string, body: string) => ({
    id, channelId, authorId: "qa-user-1", createdAt: `2026-10-01T12:06:${second}Z`, body,
  });
  const retained = message("history-retained", "00", "История из HTTP");
  const deleted = message("history-deleted", "01", "Удалено во время запроса");
  const edited = message("history-updated", "02", "Старый текст");
  const firstLive = message("first-live", "03", "Первое живое сообщение");
  const assistant = { ...message("assistant-live", "04", "Ответ ассистента в реальном времени"), authorId: "assistant", kind: "bot_assistant" };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const historyUrl = `**/channels/${channelId}/messages?limit=50`;
  await page.route(historyUrl, async route => {
    await pending;
    await route.fulfill({ json: { items: [firstLive, edited, deleted, retained] } });
  });
  const started = page.waitForRequest(historyUrl);
  await page.locator(`[data-ch="${channelId}"]`).click();
  await started;
  const live = (kind: string, payload: object) => page.evaluate(({ kind, channelId, payload }) => {
    (window as any).__CIRVO_QA__.event({ event: `message.${kind}`, channelId, workspaceId: "qa-ws", payload });
  }, { kind, channelId, payload });
  const row = (id: string) => page.locator(`.message[data-id="${id}"]`);
  try {
    await live("created", firstLive);
    await live("created", assistant);
    await live("updated", { ...edited, body: "Новый текст", editedAt: "2026-10-01T12:06:05Z" });
    await live("deleted", { id: deleted.id });
    await expect(row(assistant.id)).toBeVisible();
  } finally { release(); }
  await expect(row(retained.id)).toBeVisible();
  await expect(row(assistant.id)).toBeVisible();
  await expect(row(firstLive.id)).toHaveCount(1);
  await expect(row(edited.id)).toContainText("Новый текст");
  await expect(row(deleted.id)).toHaveCount(0);
  const next = message("next-live", "06", "После получения истории");
  await live("created", next);
  await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.state().messages.map((m: { id: string }) => m.id)))
    .toEqual([retained.id, edited.id, firstLive.id, assistant.id, next.id]);
});
