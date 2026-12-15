import { expect, test, type Page } from "@playwright/test";

const threadPath = "/api/v1/channels/qa-chat/threads/thread-1";
const root = { id: "original", channelId: "qa-chat", authorId: "qa-user-1", body: "Original text",
  createdAt: "2026-10-01T12:15:00Z", reactions: {}, isPinned: true };
const aggregate = { threadId: "thread-1", title: "First thread", messageCount: 2 };
const deletion = { event: "channel.deleted", workspaceId: "qa-ws", channelId: "qa-chat",
  payload: { channelId: "thread-1", parentChannelId: "qa-chat", workspaceId: "qa-ws", rootMessageId: "original" } };

async function setup(page: Page, active = true) {
  const deletions: string[] = [];
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() === "DELETE") {
      deletions.push(path);
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith("/capabilities")) return route.fulfill({ json: { actions: ["channel.view", "message.write"] } });
    // Simulate a delayed page from before deletion, received after the socket event.
    const items = path.endsWith("/qa-chat/messages") ? [{ ...root, thread: aggregate }] : [];
    return route.fulfill({ json: { items } });
  });
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(({ active, root, aggregate }) => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(3);
    const s = qa.state();
    s.workspaces[0].role = "member";
    s.me.isRoot = false;
    const thread = { ...s.channels[0], id: "thread-1", name: "Study <b>safe</b>", kind: "thread",
      parentChannelId: "qa-chat", rootMessageId: root.id, threadCreatorId: "qa-me" };
    const sibling = { ...thread, id: "thread-2", name: "Second", rootMessageId: "second" };
    s.channels.push(thread, sibling);
    s.memberSidebarOpen = false;
    s.unread = { "thread-1": 4, "thread-2": 1 };
    s.notifications = [thread, sibling].map((c, i) => ({ id: "n"+i, kind: "mention", createdAt: c.createdAt,
      payload: { channelId: c.id, messageId: "reply"+i, workspaceId: "qa-ws" } }));
    s.search.hits = [thread, sibling].map((c, i) => ({ id: "reply"+i, channelId: c.id, authorId: "qa-user-1",
      channelName: c.name, body: "Match", highlight: "Match", createdAt: c.createdAt }));
    const messages = [{ ...root, thread: aggregate }, { ...root, id: "second", body: "Neighbor",
      thread: { ...aggregate, threadId: sibling.id, title: sibling.name } }];
    s.selectedChannelId = active ? thread.id : "qa-chat";
    s.messages = active ? [{ ...root, channelId: thread.id, id: "reply0", body: "Reply" }] : messages;
    s.channelPins = s.messages.slice();
    s.channelPinsChannelId = s.selectedChannelId;
    qa.render();
  }, { active, root, aggregate });
  return deletions;
}

async function emit(page: Page, event: object) {
  await page.evaluate(e => (window as any).__CIRVO_QA__.event(e), event);
}

test("creator can cancel safely and delete only the thread, returning to the root channel", async ({ page }) => {
  const calls = await setup(page);
  const remove = page.getByRole("button", { name: "Удалить тред", exact: true });
  await remove.click();
  const dialog = page.locator(".dlg-card");
  await expect(dialog.locator(".dlg-title")).toHaveText("Удалить тред «Study <b>safe</b>»?");
  await expect(dialog.locator("b")).toHaveCount(0);
  await expect(dialog).toContainText("Исходное сообщение останется в канале");
  await expect(dialog.locator(".dlg-cancel")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(remove).toBeFocused();
  expect(calls).toEqual([]);
  await remove.press("Enter");
  await expect(dialog.locator(".dlg-cancel")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.locator(".dlg-confirm")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#message-list")).toContainText("Original text");
  await expect(page.locator(".thread-chip")).toHaveCount(0);
  await expect(page.locator(".action-thread")).toHaveCount(1);
  await expect(page.locator(".status-bar")).toHaveCount(0);
  expect(calls).toEqual([threadPath]);
  await emit(page, deletion);
  expect(await page.evaluate(() => {
    const s = (window as any).__CIRVO_QA__.state();
    return [s.selectedChannelId, s.channels.map((c:any) => c.id), s.unread, s.notifications.map((n:any) => n.id),
      s.search.hits.map((h:any) => h.id), s.channelPins, s.messages[0].thread];
  })).toEqual(["qa-chat", ["qa-chat", "qa-voice", "thread-2"], { "qa-chat": 0, "thread-2": 1 }, ["n1"], ["reply1"], [], null]);
});

test("other clients lose the chip, stale events cannot revive it or remove a replacement", async ({ page }) => {
  const calls = await setup(page, false);
  await expect(page.locator(".thread-chip")).toHaveCount(2);
  await emit(page, deletion);
  await expect(page.locator(".thread-chip")).toHaveCount(1);
  await expect(page.locator(".thread-chip")).toContainText("Second");
  await expect(page.locator("#message-list")).toContainText("Original text");
  const created = (id: string) => ({ event: "channel.created", workspaceId: "qa-ws", channelId: id,
    payload: { id, workspaceId: "qa-ws", kind: "thread", parentChannelId: "qa-chat", rootMessageId: "original",
      name: "New thread", createdAt: root.createdAt, threadCreatorId: "qa-user-1" } });
  await emit(page, created("thread-1"));
  await emit(page, { event: "message.created", channelId: "thread-1", payload: { ...root, channelId: "thread-1" } });
  await emit(page, { event: "notification.created", payload: { id: "stale", kind: "mention", payload: { channelId: "thread-1" } } });
  await expect(page.locator(".thread-chip")).toHaveCount(1);
  await emit(page, created("new-id"));
  await emit(page, deletion);
  await expect(page.locator(".thread-chip")).toHaveCount(2);
  await expect(page.locator('[data-ch-open="new-id"]')).toContainText("New thread");
  expect(await page.evaluate(() => {
    const s = (window as any).__CIRVO_QA__.state();
    return [s.selectedChannelId, s.channelPins.map((m:any) => m.thread?.threadId ?? null),
      s.notifications.map((n:any) => n.id), s.unread, s.search.hits.map((h:any) => h.id)];
  })).toEqual(["qa-chat", [null, "thread-2"], ["n1"], { "thread-2": 1 }, ["reply1"]]);
  expect(calls).toEqual([]);
});

test("moderator can act on legacy threads, ordinary members and forum posts have no action", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 610 });
  await setup(page);
  await page.evaluate(async () => {
    const locale = "/src/app/i18n.ts";
    (await import(locale)).setLocale("en");
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    state.channels[2].threadCreatorId = undefined;
    qa.render();
  });
  await expect(page.locator("[data-thread-delete]")).toHaveCount(0);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().workspaces[0].role = "moderator";
    qa.render();
  });
  const remove = page.getByRole("button", { name: "Delete thread" });
  await expect(remove).toBeInViewport();
  await page.setViewportSize({ width: 420, height: 610 });
  const backEdge = await page.locator(".thread-back").evaluate(el => el.getBoundingClientRect().right);
  expect(await remove.evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThan(backEdge);
  await expect(remove).toBeInViewport();
  await remove.click();
  await expect(page.locator(".dlg-body")).toContainText("original message will stay");
  await page.keyboard.press("Escape");
  await expect(page.locator(".dlg-card")).toHaveCount(0);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().channels[0].kind = "forum";
    qa.state().channels[2].rootMessageId = undefined;
    qa.render();
  });
  await expect(page.locator("[data-thread-delete]")).toHaveCount(0);
});

test("access denial preserves replies and a concurrent delete does not target a replacement", async ({ page }) => {
  const calls = await setup(page);
  await page.route("**" + threadPath, route => route.fulfill({ status: 403,
    json: { error: { code: "authorization_denied", message: "cannot delete this thread" } } }), { times: 1 });
  await page.locator("[data-thread-delete]").click();
  await page.locator(".dlg-confirm").click();
  await expect(page.locator(".status-bar")).toContainText("нет права удалить этот тред");
  await expect(page.locator("#message-list")).toContainText("Reply");
  await page.locator("[data-thread-delete]").click();
  await emit(page, deletion);
  await page.locator(".dlg-confirm").click();
  await expect(page.locator(".dlg-card")).toHaveCount(0);
  await expect(page.locator("#message-list")).toContainText("Original text");
  expect(calls).toEqual([]);
});

test("full resync after a missed delete clears obsolete replies and returns to a visible parent", async ({ page }) => {
  const calls = await setup(page);
  const { workspaces, channels } = await page.evaluate(() => {
    const state = (window as any).__CIRVO_QA__.state();
    return { workspaces: state.workspaces, channels: state.channels.filter((c:any) => c.id !== "thread-1") };
  });
  await page.route("**/api/v1/workspaces", route => route.fulfill({ json: { items: workspaces } }));
  await page.route("**/qa-ws/channels", route => route.fulfill({ json: { items: channels } }));
  await page.route("**/qa-chat/messages?*", route => route.fulfill({ json: { items: [root] } }));
  await page.evaluate(async () => {
    const state = "/src/app/state.ts";
    const loaders = "/src/app/ui/loaders.ts";
    const { uiContext } = await import(state);
    uiContext.realtimeClient.beginSnapshot();
    await (await import(loaders)).resyncAfterReconnect(20);
  });
  await expect(page.locator("#message-list")).toContainText("Original text");
  await expect(page.locator(".thread-chip")).toHaveCount(0);
  expect(await page.evaluate(() => {
    const s = (window as any).__CIRVO_QA__.state();
    return [s.selectedChannelId, s.search.hits.map((h:any) => h.id), s.channelPins];
  })).toEqual(["qa-chat", ["reply1"], []]);
  expect(calls).toEqual([]);
});

test("a delayed HTTP acknowledgment never pulls the reader away from a different conversation", async ({ page }) => {
  await setup(page);
  let release!: () => void;
  const complete = new Promise<void>(resolve => { release = resolve; });
  await page.route("**" + threadPath, async route => {
    await complete;
    await route.fulfill({ status: 204 });
  });
  await page.locator("[data-thread-delete]").click();
  const started = page.waitForRequest("**" + threadPath);
  await page.locator(".dlg-confirm").click();
  await started;
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().selectedChannelId = "thread-2";
    qa.state().messages = [];
    qa.render();
  });
  release();
  await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.state().channels.length)).toBe(3);
  await emit(page, deletion);
  expect(await page.evaluate(() => (window as any).__CIRVO_QA__.state().selectedChannelId)).toBe("thread-2");
});

test("Enter on Cancel does not confirm another destructive dialog", async ({ page }) => {
  await setup(page);
  const result = page.evaluate(async () => {
    const path = "/src/app/dialogs.ts";
    return (await import(path)).confirmDialog({ title: "Remove", danger: true });
  });
  await expect(page.locator(".dlg-confirm")).toBeFocused();
  await page.locator(".dlg-cancel").focus();
  await page.keyboard.press("Enter");
  expect(await result).toBe(false);
});

test("quick cancellation during initial focus leaves keyboard control on the next action", async ({ page }) => {
  await setup(page);
  const keptFocus = await page.evaluate(async () => {
    const path = "/src/app/dialogs.ts";
    const { confirmDialog, promptDialog } = await import(path);
    const action = document.body.appendChild(document.createElement("button"));
    try {
      for (const show of [confirmDialog, promptDialog]) {
        const closed = show({ title: "Test" });
        document.querySelector<HTMLButtonElement>(".dlg-cancel")!.click();
        action.focus();
        await closed;
        if (document.activeElement !== action) return false;
      }
      return true;
    } finally {
      action.remove();
    }
  });
  expect(keptFocus).toBe(true);
});
