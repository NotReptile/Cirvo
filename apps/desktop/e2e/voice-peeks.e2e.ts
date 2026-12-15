import { expect, test, type Page } from "@playwright/test";

const createdAt = "2026-10-01T12:00:00Z";
const workspace = "qa-rooms";
const channel = (id: string, workspaceId: string, kind = "voice") => ({
  id, workspaceId, kind, isPrivate: false, position: 0, name: id, createdAt, actions: ["channel.view"],
});

async function seed(page: Page): Promise<void> {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(id => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    qa.state().workspaces.push({ ...qa.state().workspaces[0], id, name: "Голосовые комнаты" });
    qa.render();
  }, workspace);
}

function live(page: Page, event: string, channelId: string, payload: object, workspaceId?: string): Promise<void> {
  return page.evaluate(envelope => (window as any).__CIRVO_QA__.event(envelope), {
    event, channelId, workspaceId, payload: { channelId, ...payload },
  });
}

function participant(sessionId: string, membershipId?: string, joinedAt = createdAt) {
  return { sessionId, membershipId, joinedAt, userId: "qa-user-1", username: "qa_user_1" };
}

const inline = (page: Page, session: string) => page.locator(`[data-voice-inline-session="${session}"]`);
const tile = (page: Page, session: string) => page.locator(`[data-voice-tile="${session}"]`);

test("voice snapshots keep live joins, last departures and both devices in sidebar and preview", async ({ page }) => {
  await seed(page);
  const main = channel("qa-voice-main", workspace);
  const empty = channel("qa-voice-empty", workspace);
  const failed = channel("qa-voice-failed", workspace);
  await page.route(`**/${workspace}/channels`, route => route.fulfill({ json: { items: [main, empty, failed] } }));
  const old = participant("device-a", "old-membership");
  const newMembership = participant("device-a", "new-membership", "2026-10-01T12:01:00Z");
  const oldOnly = participant("already-left", "left-membership");
  const fromHTTP = participant("http-only", "http-membership");
  const lone = participant("last-in-room", "last-membership");
  const secondDevice = participant("device-b");
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const requests: string[] = [];
  await page.route("**/voice/participants", async route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-3)!;
    const first = !requests.includes(id);
    requests.push(id);
    await delayed;
    if (id === failed.id) return route.fulfill({ status: 403, json: {} });
    const items = id === main.id ? first ? [old, oldOnly, fromHTTP] : [newMembership, secondDevice, fromHTTP] : [lone];
    await route.fulfill({ json: { items } });
  });

  const started = page.waitForRequest(`**/${main.id}/voice/participants`);
  const emptyResponse = page.waitForResponse(`**/${empty.id}/voice/participants`);
  await page.locator(`[data-ws="${workspace}"]`).click();
  await started;
  await expect(page.locator(`[data-ch="${main.id}"]`)).toBeVisible();
  try {
    await live(page, "voice.joined", main.id, newMembership, workspace);
    // Older servers omit workspace and membership for some participants.
    await live(page, "voice.joined", main.id, secondDevice);
    await live(page, "voice.left", main.id, old, workspace);
    // The pending snapshot may contain a participant the client has yet to see.
    await live(page, "voice.left", main.id, oldOnly, workspace);
    await live(page, "voice.joined", empty.id, lone, workspace);
    await expect(inline(page, lone.sessionId)).toHaveCount(1);
    await live(page, "voice.left", empty.id, lone, workspace);
    await live(page, "voice.joined", failed.id, participant("failed-room-peer"), workspace);
    await expect(tile(page, newMembership.sessionId)).toHaveCount(1);
    await expect(tile(page, "device-b")).toHaveCount(1);
    await expect(inline(page, lone.sessionId)).toHaveCount(0);
    await page.locator(`[data-ch="${empty.id}"]`).click();
    await expect(page.locator(".voice-hero")).toBeVisible();
  } finally { release(); }

  await expect(inline(page, fromHTTP.sessionId)).toHaveCount(1);
  await (await emptyResponse).finished();
  await expect(page.locator(".voice-hero")).toBeVisible();
  await expect(inline(page, "last-in-room")).toHaveCount(0);
  await expect(tile(page, "last-in-room")).toHaveCount(0);
  expect(requests.filter(id => id === main.id)).toHaveLength(1);
  expect(requests.filter(id => id === empty.id)).toHaveLength(1);

  await page.locator(`[data-ch="${main.id}"]`).click();
  for (const id of ["device-a", "device-b", "http-only"]) {
    await expect(inline(page, id)).toHaveCount(1);
    await expect(tile(page, id)).toHaveCount(1);
  }
  await expect(inline(page, "failed-room-peer")).toHaveCount(1);
  await expect(inline(page, "already-left")).toHaveCount(0);
  await expect(tile(page, "already-left")).toHaveCount(0);
  await expect(inline(page, "last-in-room")).toHaveCount(0);

  // A later old membership or another device leaving cannot remove the replacement.
  await live(page, "voice.left", main.id, old, workspace);
  await live(page, "voice.left", main.id, { sessionId: "device-b" });
  await expect(tile(page, "device-a")).toHaveCount(1);
  await expect(tile(page, "device-b")).toHaveCount(0);
  await expect(inline(page, "device-b")).toHaveCount(0);
});

test("returning to a workspace drops its older in-flight voice snapshot", async ({ page }) => {
  await seed(page);
  const room = channel("qa-voice", "qa-ws");
  const text = channel("qa-chat", "qa-ws", "text");
  const otherText = channel("qa-other-chat", workspace, "text");
  await page.route("**/qa-ws/channels", route => route.fulfill({ json: { items: [text, room] } }));
  await page.route(`**/${workspace}/channels`, route => route.fulfill({ json: { items: [otherText] } }));
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  const url = `**/${room.id}/voice/participants`;
  await page.route(url, async route => {
    const first = ++requests === 1;
    if (first) await delayed;
    await route.fulfill({ json: { items: [participant(first ? "stale-peer" : "current-peer")] } });
  });

  const started = page.waitForRequest(url);
  await page.locator(`[data-ch="${room.id}"]`).click();
  const firstRequest = await started;
  const late = page.waitForResponse(response => response.request() === firstRequest);
  try {
    await page.locator(`[data-ws="${workspace}"]`).click();
    await expect(page.locator(`[data-ch="${otherText.id}"]`)).toBeVisible();
    await live(page, "voice.joined", room.id, participant("foreign-workspace-peer"), "qa-ws");
    await page.locator('[data-ws="qa-ws"]').click();
    await expect(inline(page, "current-peer")).toHaveCount(1);
    await page.locator(`[data-ch="${room.id}"]`).click();
    await expect(tile(page, "current-peer")).toHaveCount(1);
  } finally { release(); }
  await (await late).finished();
  await expect(inline(page, "current-peer")).toHaveCount(1);
  await expect(tile(page, "current-peer")).toHaveCount(1);
  for (const id of ["stale-peer", "foreign-workspace-peer"]) {
    await expect(inline(page, id)).toHaveCount(0);
    await expect(tile(page, id)).toHaveCount(0);
  }
  expect(requests).toBeGreaterThanOrEqual(2);
});

function switches(membershipId: string, audioRevision: number, selfMuted: boolean, selfDeafened: boolean) {
  return { membershipId, audioRevision, selfMuted, selfDeafened };
}

const sidebarBadges = (page: Page, session: string) => inline(page, session).locator(".voice-tile-audio-status");
const previewBadges = (page: Page, session: string) => tile(page, session).locator(".voice-tile-audio-status");
const reconnect = (page: Page) => live(page, "sync.ready", "", { workspaces: ["qa-ws", workspace] });

test("outside the room only the audio switches reach the sidebar and preview, scoped to each lease", async ({ page }) => {
  await seed(page);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  let rows = [
    { ...participant("phone", "m1"), ...switches("m1", 1, true, false) },
    participant("laptop", "legacy"),
  ];
  const url = "**/qa-voice/voice/participants";
  await page.route(url, async route => {
    if (++calls === 1) await delayed;
    await route.fulfill({ json: { items: rows } });
  });
  const first = page.waitForRequest(url);
  await page.locator('[data-ch="qa-voice"]').click();
  await first;
  try {
    await live(page, "voice.audio_updated", "qa-voice", {
      ...switches("m1", 2, false, true), speaking: true, cameraOn: true, screenSharing: true, sessionId: "laptop",
    }, "qa-ws");
    await expect(inline(page, "phone")).toHaveCount(0); // No invented identity.
  } finally { release(); }

  await expect(sidebarBadges(page, "phone")).toHaveCount(2);
  await expect(previewBadges(page, "phone")).toHaveCount(2);
  await expect(sidebarBadges(page, "laptop")).toHaveCount(0);
  await expect(inline(page, "phone").locator(".voice-inline-camera, .voice-inline-live")).toHaveCount(0);
  await expect(inline(page, "phone")).not.toHaveClass(/speaking/);
  const stored = await page.evaluate(() => (window as any).__CIRVO_QA__.state().voicePeekAll["qa-voice"][0]);
  expect(stored).toEqual({ ...participant("phone", "m1"), ...switches("m1", 2, false, true) });
  expect(calls).toBe(1);

  await live(page, "voice.audio_updated", "qa-voice", switches("m1", 1, false, false), "qa-ws");
  await live(page, "voice.audio_updated", "qa-voice", switches("m1", 3, false, false), workspace);
  await live(page, "voice.audio_updated", "qa-voice", switches("m1", 4, false, false));
  await live(page, "voice.state", "qa-voice", { from_session_id: "phone", muted: false, speaking: true }, "qa-ws");
  await expect(sidebarBadges(page, "phone")).toHaveCount(2);
  await expect(inline(page, "phone")).not.toHaveClass(/speaking/);
  await live(page, "voice.audio_updated", "qa-voice", switches("m1", 3, true, false), "qa-ws");
  await expect(sidebarBadges(page, "phone")).toHaveCount(1);
  await expect(previewBadges(page, "phone")).toHaveCount(1);
  await live(page, "voice.audio_updated", "qa-voice", switches("m1", 4, false, false), "qa-ws");
  await expect(sidebarBadges(page, "phone")).toHaveCount(0);

  const replacement = { ...participant("phone", "m2", "2026-10-01T12:01:00Z"), ...switches("m2", 0, true, false) };
  rows = [replacement];
  await live(page, "voice.joined", "qa-voice", replacement, "qa-ws");
  await live(page, "voice.left", "qa-voice", participant("phone", "m1"), "qa-ws");
  await expect(sidebarBadges(page, "phone")).toHaveCount(1);
  const updated = page.waitForResponse(url);
  await live(page, "voice.audio_updated", "qa-voice", switches("m1", 5, true, true), "qa-ws");
  await (await updated).finished();
  await expect(sidebarBadges(page, "phone")).toHaveCount(1);
  rows = [{ ...replacement, ...switches("m2", 1, true, true) }];
  await reconnect(page);
  await expect(sidebarBadges(page, "phone")).toHaveCount(2);
  await live(page, "voice.left", "qa-voice", replacement, "qa-ws");
  await expect(inline(page, "phone")).toHaveCount(0);
  await expect(tile(page, "phone")).toHaveCount(0);
});

test("permissions refresh drops in-flight private peeks and reacquires switches after a grant", async ({ page }) => {
  await seed(page);
  const room = { ...channel("qa-voice", "qa-ws"), isPrivate: true };
  const chat = channel("qa-chat", "qa-ws", "text");
  let visible = false;
  await page.route("**/workspaces/qa-ws", route => route.fulfill({ json: { id: "qa-ws", name: "QA" } }));
  await page.route("**/workspaces/qa-ws/channels", route => route.fulfill({ json: { items: visible ? [chat, room] : [chat] } }));
  await page.route("**/workspaces/qa-ws/capabilities", route => route.fulfill({ json: { actions: ["channel.view"] } }));
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const url = "**/qa-voice/voice/participants";
  let calls = 0;
  const member = participant("device", "m1");
  await page.route(url, async route => {
    const first = ++calls === 1;
    if (first) await delayed;
    await route.fulfill({ json: { items: [{ ...member, ...switches("m1", first ? 1 : 2, true, !first) }] } });
  });
  const changed = () => live(page, "permissions.updated", "", {}, "qa-ws");
  const started = page.waitForRequest(url);
  await reconnect(page);
  const request = await started;
  const late = page.waitForResponse(response => response.request() === request);
  const selector = page.locator('[data-ch="qa-voice"]');
  try {
    await live(page, "voice.joined", "qa-voice", { ...member, ...switches("m1", 1, true, false) }, "qa-ws");
    await expect(sidebarBadges(page, "device")).toHaveCount(1);
    await changed();
    await expect(selector).toHaveCount(0);
    await expect(inline(page, "device")).toHaveCount(0);
  } finally { release(); }
  await (await late).finished();
  await live(page, "voice.audio_updated", "qa-voice", switches("m1", 3, false, false), "qa-ws");
  const stale = await page.evaluate(() => (window as any).__CIRVO_QA__.state().voicePeekAll["qa-voice"]);
  expect(stale).toBeUndefined();
  expect(calls).toBe(1);

  visible = true;
  await changed();
  await expect(selector).toBeVisible();
  await expect(sidebarBadges(page, "device")).toHaveCount(2);
  await page.route(url, route => route.fulfill({ status: 403, json: {} }));
  await reconnect(page);
  await expect(inline(page, "device")).toHaveCount(0);
});
