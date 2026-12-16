import { expect, test, type Page } from "@playwright/test";

const date = "2026-12-15T13:00:00.000Z";
const post = (id: string, channelId = "qa-chat", authorId = "qa-user-1") => ({
  id, channelId, authorId, body: `Сообщение ${id}`, createdAt: date,
});

async function emit(page: Page, ...messages: ReturnType<typeof post>[]) {
  await page.evaluate(items => {
    const qa = (window as any).__CIRVO_QA__;
    for (const payload of items) qa.event({ event: "message.created", workspaceId: "qa-ws", channelId: payload.channelId, payload });
  }, messages);
}

async function select(page: Page, channelId: string) {
  await page.evaluate(async id => {
    const path = "/src/app/ui/loaders.ts";
    await (await import(path)).selectChannel(id);
  }, channelId);
}

async function readState(page: Page) {
  return page.evaluate(() => {
    const state = (window as any).__CIRVO_QA__.state();
    return {
      count: state.unread[state.selectedChannelId] ?? 0,
      direct: state.dmUnreadTotal,
      first: state.firstUnreadId,
      following: state.stickToBottom,
      notifications: state.notifications.filter((n: any) => !n.readAt).length,
    };
  });
}

async function setup(page: Page, size = 25, notificationAck?: Promise<void>) {
  const reads: string[] = [];
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", async route => {
    const request = route.request();
    if (request.method() === "POST" && request.url().endsWith("/read")) {
      const notification = request.url().includes("/notifications/");
      reads.push(notification ? "mention" : request.postDataJSON().messageId);
      if (notification && notificationAck) await notificationAck;
    }
    return route.fulfill({ json: { items: [], actions: ["message.write", "message.attach", "message.mention"] } });
  });
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(size => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(size);
    const s = qa.state();
    s.channels.push({ ...s.channels[0], id: "qa-thread", kind: "thread", parentChannelId: "qa-chat", name: "обсуждение" });
    s.channels.push({ ...s.channels[0], id: "other", name: "команда" });
    s.dms = [{ channelId: "qa-dm", peer: s.members[1], unreadCount: 0, createdAt: s.members[1].joinedAt }];
    qa.render();
  }, size);
  return reads;
}

test("пауза канала восстанавливает уровень упоминаний и не глушит соседний канал", async ({page},info) => {
  await setup(page);
  const channel = page.locator('[data-ch="other"]');
  const mutedFor: number[] = [];
  await page.route("**/channels/other/mute", route => {
    mutedFor.push(route.request().postDataJSON().minutes);
    expect(route.request().postDataJSON()).toEqual({ minutes: 180 });
    return route.fulfill({ json: { level: "mentions", until: new Date(Date.now()+10800000).toISOString() } });
  });
  const levels: string[] = [];
  await page.route("**/channels/other/notification-pref", route => {
    levels.push(route.request().postDataJSON().level);
    return route.fulfill({json:{level:"mentions"}});
  });
  await channel.click({button:"right"});
  await page.locator('[data-channel-action="notif"][data-level="mentions"]').click();
  await expect.poll(() => levels.length).toBe(1);
  await channel.click({button:"right"});
  const main = page.locator(".channel-notif-menu");
  const trigger = main.locator('[data-channel-action="mute-picker"]');
  const submenu = page.locator("#channel-mute-durations");
  const original = (await main.boundingBox())!;
  await trigger.hover();
  await expect(submenu).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  expect(await main.boundingBox()).toEqual(original);
  expect(await submenu.locator("button").evaluateAll(items => items.map(el => el.dataset.minutes)))
    .toEqual(["15", "60", "180", "480", "1440", "0"]);
  const side = (await submenu.boundingBox())!;
  expect(side.x).toBeGreaterThan(original.x + original.width);
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  const duration = submenu.locator('[data-minutes="180"]');
  await duration.hover({steps: 12});
  await expect(submenu).toBeVisible();
  await page.screenshot({path:info.outputPath("mute.png"), animations:"disabled", clip:{
    x: original.x - 6, y: original.y - 6, width: side.x + side.width - original.x + 12,
    height: Math.max(original.height, side.y + side.height - original.y) + 12,
  }});
  expect(mutedFor).toEqual([]);
  await duration.click();
  await expect(channel).toHaveClass(/muted/);
  expect(mutedFor).toEqual([180]);
  await emit(page, post("without-alert","other"));
  await expect(channel.locator(".unread-badge")).toHaveCount(0);
  await expect(page.locator('[data-ch="qa-chat"]')).not.toHaveClass(/muted/);
  await channel.click({button:"right"});
  await page.locator(".mute-toggle").click();
  await expect(channel).not.toHaveClass(/muted/);
  expect(levels).toEqual(["mentions", "mentions"]);
});

test("меню срока открывается влево у края, закрывается при уходе и поддерживает клавиатуру", async ({page}) => {
  await page.setViewportSize({width: 800, height: 500});
  await setup(page);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().channelMenu = {channelId:"other", x:540, y:36};
    qa.render();
  });
  const main = page.locator(".channel-notif-menu");
  const trigger = main.locator('[data-channel-action="mute-picker"]');
  const submenu = page.locator("#channel-mute-durations");
  await trigger.hover();
  await expect(submenu).toBeVisible();
  const box = (await submenu.boundingBox())!;
  expect(box.x + box.width).toBeLessThan((await main.boundingBox())!.x);
  expect(box.y + box.height).toBeLessThan(500);
  await page.mouse.move(12, 12);
  await expect(submenu).toBeHidden();
  await expect(main).toBeVisible();
  await trigger.press("ArrowRight");
  await expect(submenu.locator("button").first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(submenu.locator("button").last()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(submenu).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(submenu.locator("button").first()).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(submenu).toBeHidden();
  await trigger.click();
  await expect(submenu).toBeVisible();
  await page.mouse.click(12,12);
  await expect(main).toBeHidden();
  await expect(submenu).toBeHidden();
});

test("active conversation follows live posts and assistant replies without inventing a divider", async ({ page }, info) => {
  const reads = await setup(page);
  const items = await page.evaluate(() => (window as any).__CIRVO_QA__.state().messages.slice().reverse());
  await page.route("**/qa-chat/messages?limit=50", r => r.fulfill({ json: { items } }));
  await page.route("**/qa-chat/read", r => r.request().method() === "GET"
    ? r.fulfill({ json: { lastReadAt: items[0].createdAt, lastMessageId: items[0].id } }) : r.fallback());
  await select(page, "qa-chat");
  await emit(page, { ...post("live"), body: "Кто сегодня будет?" },
    { ...post("request", "qa-chat", "qa-me"), body: "@assistant Когда сбор?" });
  const reply = { ...post("answer", "qa-chat", "assistant"), kind: "bot_assistant", body: "Сбор сегодня в 20:00.",
    replyTo: { messageId: "request", authorId: "qa-me", body: "Когда сбор?" } };
  await emit(page, reply);
  await expect(page.locator(".assistant-message")).toContainText(reply.body);
  await expect(page.locator(".new-messages-divider")).toHaveCount(0);
  await expect(page.locator("#jump-to-unread")).toBeHidden();
  expect(await readState(page)).toMatchObject({ first: null, count: 0, following: true });
  await expect.poll(() => reads).toContain("answer");
  await page.screenshot({ path: info.outputPath("active-chat.png"), animations: "disabled" });
});

test("focus, a late read echo and the next live message leave the divider at the first missed post", async ({ page }, info) => {
  let acknowledge!: () => void;
  const ack = new Promise<void>(resolve => { acknowledge = resolve; });
  const reads = await setup(page, 25, ack);
  await emit(page, { ...post("seen"), body: "Давайте сегодня пораньше?" });
  await expect.poll(() => reads).toContain("seen");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const second = { ...post("second"), body: "Зайдёшь в голосовой?" };
  await emit(page, { ...post("first"), body: "Договорились, тогда к семи." }, second, second,
    { ...post("my-message", "qa-chat", "qa-me"), body: "Да, буду." });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "channel.read", channelId: "qa-chat", payload: {
      channelId: "qa-chat", userId: "qa-me", lastMessageId: "seen", lastReadAt: "2026-12-15T13:00:01.000Z",
    } });
    qa.event({ event: "notification.created", payload: {
      id: "mention", kind: "mention", createdAt: "2026-12-15T13:00:00Z",
      payload: { messageId: "second", channelId: "qa-chat", workspaceId: "qa-ws", actorId: "qa-user-1" },
    } });
  });
  expect(await readState(page)).toMatchObject({ count: 2, notifications: 1, first: "first" });
  expect(reads).toEqual(["seen"]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => reads).toContain("my-message");
  await expect.poll(() => reads).toContain("mention");
  await emit(page, { ...post("live"), body: "Отлично, до встречи!" });
  // The mention stays unread until the server confirms the request.
  expect(await readState(page)).toMatchObject({ count: 0, notifications: 1, first: "first" });
  acknowledge();
  await expect.poll(() => readState(page)).toMatchObject({ count: 0, notifications: 0, first: "first" });
  await expect(page.locator(".new-messages-divider")).toHaveCount(1);
  await expect(page.locator('[data-row-id="first"] .new-messages-divider')).toBeInViewport();
  await page.screenshot({ path: info.outputPath("return-chat.png"), animations: "disabled" });
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await emit(page, post("later"));
  expect(await readState(page)).toMatchObject({ count: 1, first: "later" });
});

test("a modal covers a thread and retains mentions until the thread is visible again", async ({ page }) => {
  const reads = await setup(page);
  await select(page, "qa-thread");
  await emit(page, post("live", "qa-thread"));
  await expect.poll(() => reads).toContain("live");
  await page.locator("#open-search").click();
  await emit(page, post("covered", "qa-thread"), post("another", "qa-thread"));
  expect(await readState(page)).toMatchObject({ count: 2, first: "covered" });
  expect(reads).toEqual(["live"]);
  await page.keyboard.press("Escape");
  await expect.poll(() => reads).toContain("another");
  await expect(page.locator('[data-row-id="covered"] .new-messages-divider')).toBeInViewport();
  expect(await readState(page)).toMatchObject({ first: "covered", count: 0 });
});

test("hidden direct messages preserve both badges and a stale DM list cannot clear them", async ({ page }) => {
  const reads = await setup(page);
  await page.evaluate(() => { (window as any).__CIRVO_QA__.state().dmMode = true; });
  await select(page, "qa-dm");
  await emit(page, post("live", "qa-dm"));
  await expect.poll(() => reads).toContain("live");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await emit(page, post("first", "qa-dm"), post("second", "qa-dm"));
  const stale = await page.evaluate(() => (window as any).__CIRVO_QA__.state().dms.map((d: any) => ({ ...d, unreadCount: 0 })));
  await page.route("**/api/v1/dm", r => r.fulfill({ json: { items: stale } }));
  await page.evaluate(async () => { const path = "/src/app/ui/loaders.ts"; await (await import(path)).loadDMs(); });
  await expect(page.locator("#ws-rail-dm .ws-rail-badge")).toHaveText("2");
  await expect(page.locator('[data-dm="qa-dm"] .unread-badge')).toHaveText("2");
  expect(await readState(page)).toMatchObject({ count: 2, direct: 2, first: "first" });
  expect(reads).toEqual(["live"]);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => reads).toContain("second");
  await expect(page.locator("#ws-rail-dm .ws-rail-badge")).toHaveCount(0);
  await expect(page.locator('[data-row-id="first"] .new-messages-divider')).toBeInViewport();
  expect(await readState(page)).toMatchObject({ count: 0, direct: 0 });
});

test("virtual history stays anchored while new messages arrive and the jump reveals their boundary", async ({ page }) => {
  const reads = await setup(page, 1200);
  const list = page.locator("#message-list");
  const anchor = page.locator('[data-row-id="qa-message-1190"]');
  await list.evaluate(el => { el.scrollTop -= 350; });
  await expect.poll(() => readState(page)).toMatchObject({ following: false });
  const before = (await anchor.boundingBox())!.y;
  await emit(page, post("first"), post("second"));
  await expect(page.locator("#jump-to-unread")).toContainText("2");
  expect((await anchor.boundingBox())!.y).toBeCloseTo(before, 0);
  expect(reads).toEqual([]);
  await page.locator("#jump-to-unread").click();
  await expect(page.locator('[data-row-id="first"] .new-messages-divider')).toBeInViewport();
  await expect.poll(() => reads).toContain("second");
  await expect(page.locator("#jump-to-unread")).toBeHidden();
  await emit(page, post("live"));
  await expect(page.locator('[data-row-id="live"]')).toBeInViewport();
  await expect(page.locator(".new-messages-divider")).toHaveCount(1);
});

test("a long missed batch opens at its first message and stays unread until scrolling to the tail", async ({ page }) => {
  const reads = await setup(page);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await emit(page, ...Array.from({ length: 32 }, (_, i) => post(`missed-${i}`, "qa-chat", `qa-user-${i % 3}`)));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator('[data-row-id="missed-0"] .new-messages-divider')).toBeInViewport();
  expect(await readState(page)).toMatchObject({ count: 32, following: false });
  expect(reads).toEqual([]);
  await page.locator("#message-list").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => reads).toContain("missed-31");
  expect(await readState(page)).toMatchObject({ count: 0, following: true });
});

test("another channel keeps its own first unread item through selection and deletion", async ({ page }) => {
  const reads = await setup(page);
  const items = [post("first", "other"), post("second", "other")];
  await emit(page, ...items);
  expect(await readState(page)).toMatchObject({ count: 0, first: null });
  await page.route("**/other/messages?limit=50", r => r.fulfill({ json: { items: items.slice().reverse() } }));
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await select(page, "other");
  expect(await readState(page)).toMatchObject({ first: "first", count: 2 });
  await page.evaluate(() => (window as any).__CIRVO_QA__.event({ event: "message.deleted", channelId: "other", payload: { id: "first" } }));
  expect(await readState(page)).toMatchObject({ first: "second", count: 1 });
  expect(reads).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => reads).toContain("second");
  expect(await readState(page)).toMatchObject({ first: "second", count: 0 });
});

test("marking another channel as read starts a new boundary on its next message", async ({ page }) => {
  await setup(page);
  await emit(page, post("previous", "other"));
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().channelMenu = { channelId: "other", x: 90, y: 120 };
    qa.render();
  });
  await page.locator('[data-channel-action="mark-read"]').click();
  const count = () => page.evaluate(() => (window as any).__CIRVO_QA__.state().unread.other);
  await expect.poll(count).toBe(0);
  await emit(page, post("next", "other"));
  await expect.poll(count).toBe(1);
});

test("arrival before initial history finishes is not a missed message when the open chat displays it", async ({ page }) => {
  const reads = await setup(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/other/messages?limit=50", async route => {
    await gate;
    await route.fulfill({ json: { items: [] } });
  });
  await page.route("**/other/read", route => route.request().method() === "GET"
    ? route.fulfill({ json: { lastReadAt: "2026-12-10T18:00:00Z" } }) : route.fallback());
  const waiting = page.waitForRequest("**/other/messages?limit=50");
  const selected = select(page, "other");
  await waiting;
  await emit(page, post("arrived", "other"));
  await expect(page.locator('[data-row-id="arrived"]')).toBeInViewport();
  release();
  await selected;
  await expect.poll(() => reads).toContain("arrived");
  expect(await readState(page)).toMatchObject({ first: null, count: 0 });
  await expect(page.locator(".new-messages-divider")).toHaveCount(0);
});

test("resync preserves the first missed reply, counts it once and ignores later stale snapshots", async ({ page }) => {
  const reads = await setup(page);
  const old = await page.evaluate(() => (window as any).__CIRVO_QA__.state().messages.at(-1));
  const recent = [post("second"), post("first"), old];
  await page.route("**/qa-chat/messages?limit=50", r => r.fulfill({ json: { items: recent } }));
  await page.route("**/qa-ws/unread", r => r.fulfill({ json: { items: [{ channelId: "qa-chat", unreadCount: 2 }] } }));
  await page.evaluate(async () => {
    window.dispatchEvent(new Event("blur"));
    const path = "/src/app/ui/loaders.ts";
    const { loadUnread, backfillSelectedChannel } = await import(path);
    await loadUnread("qa-ws");
    await backfillSelectedChannel();
    await backfillSelectedChannel();
  });
  expect(await readState(page)).toMatchObject({ count: 2, first: "first" });
  expect(reads).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => reads).toContain("second");
  await page.evaluate(async () => {
    const path = "/src/app/ui/loaders.ts";
    await (await import(path)).loadUnread("qa-ws");
  });
  expect(await readState(page)).toMatchObject({ count: 0, first: "first" });
});

test("a missed boundary before the initial history page is restored by message ID", async ({ page }) => {
  const reads = await setup(page, 5);
  const items = Array.from({ length: 60 }, (_, i) =>
    post(`missed-${String(i).padStart(2, "0")}`, "other", `qa-user-${i % 3}`));
  await emit(page, ...items);
  await page.route("**/other/messages?limit=50", r => r.fulfill({
    json: { items: items.slice(-50).reverse(), nextCursor: "earlier" },
  }));
  await page.route("**/other/messages?limit=100&around=missed-00", r => r.fulfill({
    json: { items: items.slice(0, 20).reverse() },
  }));
  await select(page, "other");
  await expect(page.locator('[data-row-id="missed-00"] .new-messages-divider')).toBeInViewport();
  expect(await readState(page)).toMatchObject({ first: "missed-00", count: 60, following: false });
  expect(reads).toEqual([]);
  await page.locator("#message-list").evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => reads).toContain("missed-59");
});

test("native dialogs and confirmations outside the shell defer read receipts", async ({ page }) => {
  const reads = await setup(page);
  await page.evaluate(() => document.body.appendChild(document.createElement("dialog")).showModal());
  await emit(page, post("under-dialog"));
  expect(await readState(page)).toMatchObject({ first: "under-dialog", count: 1 });
  expect(reads).toEqual([]);
  await page.evaluate(() => document.querySelector("dialog:modal")!.dispatchEvent(new Event("cancel")));
  await page.evaluate(() => document.querySelector<HTMLDialogElement>("dialog:modal")?.close());
  await expect.poll(() => reads).toContain("under-dialog");
  await page.evaluate(async () => {
    const path = "/src/app/dialogs.ts";
    void (await import(path)).confirmDialog({ title: "Тест" });
  });
  await emit(page, post("under-confirm"));
  expect(await readState(page)).toMatchObject({ first: "under-confirm", count: 1 });
  expect(reads).not.toContain("under-confirm");
  await page.locator(".dlg-cancel").click();
  await expect.poll(() => reads).toContain("under-confirm");
});
