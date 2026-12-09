import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(12));
});

test("the self strip, member list and settings share personal and role styling", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const avatar = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/l8AAAAASUVORK5CYII=",
    "base64",
  );
  await page.route("**/api/v1/media/fixture-avatar", route => route.fulfill({ contentType: "image/png", body: avatar }));
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    Object.assign(state.me, { presenceMode: "dnd", customStatus: "Занят" });
    state.members = [...state.members, {
      userId: state.me.id, username: state.me.username, displayName: state.me.displayName,
      role: "owner", joinedAt: "2026-10-01T12:00:00Z",
      avatarDecoration: "frost", avatarMediaId: "fixture-avatar",
      nameGradient: "#23a5bc,#7360c8", badgeEmoji: "✨", badgeLabel: "Профиль",
    }];
    qa.render();
  });
  const strip = page.locator("#open-self-profile");
  const member = page.locator('.member-sidebar [data-member-user="qa-me"]');
  for (const surface of [strip, member]) {
    await expect(surface.locator(".avatar-deco-frost")).toHaveAttribute("data-avatar-media", "fixture-avatar");
    await expect(surface.locator(".avatar-deco-frost img")).toBeAttached();
    await expect(surface.locator(".profile-badge")).toHaveText("✨");
    await expect(surface).toContainText("Занят");
  }
  const stripName = strip.locator(".user-name > span:first-child");
  const memberName = member.locator(".member-sidebar-name");
  expect(await stripName.getAttribute("style")).toEqual(await memberName.getAttribute("style"));
  await page.locator("#open-profile").click();
  const settings = page.locator(".settings-user");
  await expect(settings.locator(".avatar-deco-frost")).toBeAttached();
  await expect(settings.locator(".profile-badge")).toHaveText("✨");
  await expect(settings.locator(".settings-user-name > span:first-child")).toHaveAttribute("style", /linear-gradient/);
  await page.locator(".settings-close").click();

  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "user.updated", payload: { userId: "qa-me", nameGradient: "" } });
  });
  await expect(stripName).toHaveAttribute("style", /color:/);
  expect(await stripName.getAttribute("style")).toEqual(await memberName.getAttribute("style"));
  await page.locator("#open-profile").click();
  await page.locator('[data-settings-tab="appearance"]').click();
  await page.locator("#ap-role-colors").uncheck();
  await page.locator(".settings-close").click();
  await expect(stripName).not.toHaveAttribute("style", /color:/);
  await expect(memberName).not.toHaveAttribute("style", /color:/);

  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().members = [];
    Object.assign(qa.state().me, { avatarDecoration: "frost", badgeEmoji: "✨" });
    qa.render();
  });
  await expect(strip.locator(".avatar-deco-frost")).toBeAttached();
  await expect(strip.locator(".profile-badge")).toHaveText("✨");
});

test("a delayed list of members cannot replace a newer live message-card update", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/workspaces/qa-ws/members", async route => {
    await pending;
    await route.fulfill({ json: { items: [
      { userId: "qa-user-1", username: "qa_user_1", role: "member", joinedAt: "2026-10-01T12:00:00Z", messageCard: "outline" },
    ] } });
  });
  const load = page.waitForRequest(request => request.url().endsWith("/workspaces/qa-ws/members"));
  await page.evaluate(async () => {
    const module = await import("/src/app/ui/loadMembers.ts");
    void module.loadMembers();
  });
  await load;
  await page.evaluate(() => (window as any).__CIRVO_QA__.event({
    event: "user.updated", payload: { userId: "qa-user-1", messageCard: "glass" },
  }));
  release();
  const message = page.locator('.message[data-id="qa-message-1"]');
  await expect(message.locator(".message-card-glass")).toBeAttached();
  await expect(message.locator(".message-card-outline")).toHaveCount(0);
});

test("the author's preset updates older messages and preserves edit, grouping and reactions", async ({ page }) => {
  const saves: string[] = [];
  await page.route("**/api/v1/users/me", route => {
    const body = route.request().postDataJSON() ?? {};
    if (route.request().method() === "PUT") saves.push(body.messageCard);
    return route.fulfill({ json: { id: "qa-me", username: "qa_me", email: "qa@example.test", ...body } });
  });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    state.messages = state.messages.map((message: any, index: number) => index >= 10 ? {
      ...message, authorId: state.me.id, reactions: { "👍": { count: 2, mine: false } },
    } : message);
    qa.render();
  });
  const first = page.locator('.message[data-id="qa-message-10"]');
  const last = page.locator('.message[data-id="qa-message-11"]');
  await expect(last).toHaveClass(/message-grouped/);
  await expect(last.locator(".message-card")).toHaveCount(0);
  await page.locator("#open-profile").click();
  await page.locator('[data-open-catalog="message-card"]').click();
  await page.locator('label:has(input[name="ps-message-card"][value="glass"])').click();
  await expect(page.locator(".profile-message-card-preview .message-card-glass")).toBeVisible();
  await page.locator("#ps-style-save").click();
  await expect(page.locator(".profile-style-section .profile-save-feedback")).toHaveText("Стиль сохранён");
  expect(saves).toEqual(["glass"]);
  await page.locator(".settings-close").click();
  await expect(first.locator(".message-card-glass")).toBeVisible();
  await expect(last.locator(".message-card-glass")).toBeVisible();
  await expect(last).toHaveClass(/message-grouped/);
  await expect(last.locator(".reaction-chip")).toContainText("2");
  await last.hover();
  await last.locator(".action-edit").click();
  await expect(last.locator(".message-card-glass .edit-form")).toBeVisible();
  await last.locator(".cancel-edit").click();
  await expect(last.locator(".message-card-glass .reaction-chip")).toBeVisible();

  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "user.updated", payload: { userId: "qa-user-1", messageCard: "outline" } });
  });
  await expect(page.locator('.message[data-id="qa-message-1"] .message-card-outline')).toBeVisible();
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "user.updated", payload: { userId: "qa-user-1", messageCard: "" } });
  });
  await expect(page.locator('.message[data-id="qa-message-1"] .message-card')).toHaveCount(0);
});

test("a DM reads the peer's preset and system and assistant messages stay independent", async ({ page }) => {
  const peer = { userId: "qa-user-4", username: "qa_user_4", displayName: "Приватный профиль", messageCard: "outline" };
  await page.route("**/api/v1/dm", route => route.fulfill({ json: {
    items: [{ channelId: "qa-card-dm", peer, createdAt: "2026-10-01T12:00:00Z", unreadCount: 0 }],
  } }));
  const createdAt = "2026-10-01T12:00:00Z";
  await page.route("**/api/v1/channels/qa-card-dm/messages?**", route => route.fulfill({ json: {
    items: [
      { id: "qa-dm-assistant", kind: "bot_assistant", authorId: peer.userId, channelId: "qa-card-dm", body: "Ответ ассистента", createdAt },
      { id: "qa-dm-system", kind: "member_joined", authorId: peer.userId, channelId: "qa-card-dm", body: "Сообщение системы", createdAt },
      { id: "qa-dm-peer", authorId: peer.userId, channelId: "qa-card-dm", body: "Личное сообщение", createdAt },
    ],
  } }));
  await page.locator("#ws-rail-dm").click();
  await page.locator('.dm-item[data-dm="qa-card-dm"]').click();
  await expect(page.locator('.message[data-id="qa-dm-peer"] .message-card-outline')).toBeVisible();
  await expect(page.locator('.message[data-id="qa-dm-peer"] .author')).toHaveText(peer.displayName);
  await expect(page.locator(".assistant-message-card")).toBeVisible();
  await expect(page.locator(".message-system")).toBeVisible();
  await expect(page.locator(".assistant-message .message-card, .message-system .message-card")).toHaveCount(0);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "user.updated", payload: { userId: "qa-user-4", messageCard: "glass" } });
  });
  await expect(page.locator('.message[data-id="qa-dm-peer"] .message-card-glass')).toBeVisible();
  await expect(page.locator(".assistant-message .message-card, .message-system .message-card")).toHaveCount(0);
});
