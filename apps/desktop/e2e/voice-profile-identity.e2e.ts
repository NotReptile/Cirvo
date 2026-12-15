import { expect, test } from "@playwright/test";

const selfRow = '[data-voice-inline-session="qa-session"]';
const peerRow = '[data-voice-inline-session="peer-0"]';
const selfTile = '[data-voice-tile="qa-session"]';
const peerTile = '[data-voice-tile="peer-0"]';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route("**/api/**", route => route.fulfill({ json: { items: [], actions: [] } }));
  const avatar = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/l8AAAAASUVORK5CYII=",
    "base64",
  );
  await page.route("**/api/v1/media/voice-fixture-*", route => route.fulfill({ contentType: "image/png", body: avatar }));
  await page.route("**/api/v1/users/qa-user-0", route => route.fulfill({ json: {
    id: "qa-user-0", username: "qa_user_0", displayName: "Пилот", badgeEmoji: "🚀",
  } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async () => {
    const stateModule = "/src/app/state.ts";
    const { uiContext } = await import(stateModule);
    const qa = (window as any).__CIRVO_QA__;
    uiContext.connState = "connected";
    qa.seed(5);
    const s = qa.state();
    const self = { nameGradient: "#fe6688,#8866ff", avatarDecoration: "frost", badgeEmoji: "✨",
      avatarMediaId: "voice-fixture-self", presenceMode: "idle", customStatus: "На связи" };
    Object.assign(s.me, self, { displayName: "Штурман" });
    s.members = [{ userId: "qa-me", username: "qa_me", role: "owner" }, ...s.members.map((member: any) =>
      member.userId === "qa-user-0" ? { ...member, displayName: "Пилот", role: "pilot", avatarDecoration: "frost",
        avatarMediaId: "voice-fixture-peer", badgeEmoji: "🚀", customStatus: "В полёте" } : member)];
    s.wsRoles = [{ code: "pilot", color: "#fd8855", memberUserIds: ["qa-user-0"] }];
    uiContext.userColorCache = null;
    const channel = s.channels.find((entry: any) => entry.id === "qa-voice");
    s.channels.push({ ...channel, id: "qa-voice-next", name: "Вторая комната", position: 500 });
    qa.capabilities.workspaceCapabilities.set("qa-ws", { mode: "known", actions: ["voice.move_members"] });
    s.selectedChannelId = "qa-voice";
    const joinedAt = "2026-10-10T00:00:00Z";
    const participants = [
      { userId: "qa-me", sessionId: "qa-session", username: "qa_me", displayName: "Старое своё имя", joinedAt },
      { userId: "qa-user-0", sessionId: "peer-0", username: "qa_user_0", displayName: "Старое имя пилота", joinedAt },
    ];
    s.voicePeekAll = { "qa-voice": participants };
    const remote = new MediaStream();
    const moves: string[][] = [];
    (window as any).__voiceProfileFixture = { moves, join: () => {
      s.voiceSnapshot = { state: "active", channelId: "qa-voice", selfSessionId: "qa-session", error: null,
        muted: false, cameraOn: false, screenSharing: false, participants };
      qa.render();
    } };
    qa.replaceVoiceManager({
      getSnapshot: () => s.voiceSnapshot,
      isActive: () => s.voiceSnapshot?.state === "active",
      getLocalStream: () => null,
      getRemoteStream: () => remote,
      getLocalVideoStream: () => null,
      getRemoteVideoStream: () => remote,
      getRemoteAudioTracks: () => ({ voice: null, screen: null }),
      moveParticipant: async (...args: string[]) => { moves.push(args); },
    });
    qa.render();
  });
});

test("voice previews and the active stage share current profile appearance with the sidebar", async ({ page }) => {
  const strip = page.locator("#open-self-profile");
  const stripStyle = await strip.locator(".user-name > span:first-child").getAttribute("style");
  expect(stripStyle).toContain("linear-gradient");
  const checkProfile = async (row: string, tile: string, name: string, nameStyle: string | RegExp, media: string, badge: string) => {
    const inline = page.locator(row);
    const stage = page.locator(tile);
    await expect(inline.locator(".voice-inline-name")).toHaveText(name);
    await expect(stage.locator(".voice-name")).toContainText(name);
    for (const [region, selector] of [[inline, ".voice-inline-name"], [stage, ".voice-name"]] as const) {
      await expect(region.locator(selector)).toHaveAttribute("style", nameStyle);
      await expect(region.locator(".avatar-deco-frost")).toHaveAttribute("data-avatar-media", media);
      await expect(region.locator(".avatar-deco-frost img")).toBeAttached();
      await expect(region.locator(".profile-badge")).toHaveText(badge);
    }
  };

  const expectProfiles = async () => {
    await checkProfile(selfRow, selfTile, "Штурман", stripStyle!, "voice-fixture-self", "✨");
    await checkProfile(peerRow, peerTile, "Пилот", /--role-ink:#fd8855;/, "voice-fixture-peer", "🚀");
    await expect(page.locator(`${selfTile} .voice-tile-custom-status`)).toHaveText("На связи");
    await expect(page.locator(`${peerTile} .voice-tile-custom-status`)).toHaveText("В полёте");
  };

  await expect(page.getByRole("button", { name: "Войти в голосовой" })).toBeVisible();
  await expectProfiles();
  await page.evaluate(() => (window as any).__voiceProfileFixture.join());
  await expect(page.locator(`${selfTile} .voice-name`)).toHaveText("Штурман (вы)");
  await expectProfiles();
  await page.locator('[data-ch="qa-chat"]').click();
  const member = page.locator('.member-sidebar [data-member-user="qa-user-0"]');
  await expect(member.locator(".member-sidebar-name")).toHaveAttribute("style", /--role-ink:#fd8855;/);
  await expect(member.locator(".avatar-deco-frost")).toHaveAttribute("data-avatar-media", "voice-fixture-peer");
  await expect(member.locator(".profile-badge")).toHaveText("🚀");
});

test("voice profiles update in place and preserve profile clicks and drag-to-channel", async ({ page }) => {
  const peer = page.locator(peerRow);
  const profileButton = peer.getByRole("button", { name: "Профиль Пилот" });
  await profileButton.click();
  await expect(page.locator(".user-profile-popup")).toContainText("Пилот");
  await page.keyboard.press("Escape");
  await expect(profileButton).toBeFocused();
  await expect(page.locator(peerTile)).toBeVisible();

  await page.evaluate(() => (window as any).__voiceProfileFixture.join());
  await profileButton.click({ button: "right" });
  await expect(page.getByRole("slider", { name: "Голос" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(peer).toHaveAttribute("draggable", "true");
  await profileButton.locator(".voice-inline-name").dragTo(page.locator('[data-ch="qa-voice-next"]'));
  await expect.poll(() => page.evaluate(() => (window as any).__voiceProfileFixture.moves)).toEqual([
    ["qa-voice", "qa-voice-next", "peer-0"],
  ]);

  const stage = page.locator(peerTile);
  const video = await stage.locator("video").elementHandle();
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "user.updated", payload: { userId: "qa-user-0", displayName: "Капитан",
      avatarMediaId: "voice-fixture-peer-next", avatarDecoration: "ember",
      nameGradient: "#ffaa33,#8877ff", badgeEmoji: "🛰️" } });
    qa.event({ event: "user.updated", payload: { userId: "qa-me", displayName: "Второй пилот", nameGradient: "" } });
  });
  await expect(peer.getByRole("button", { name: "Профиль Капитан" })).toBeVisible();
  await expect(stage.locator(".voice-name")).toHaveText("Капитан");
  for (const [region, selector] of [[peer, ".voice-inline-name"], [stage, ".voice-name"]] as const) {
    await expect(region.locator(selector)).toHaveAttribute("style", /linear-gradient/);
    await expect(region.locator(".avatar-deco-ember")).toHaveAttribute("data-avatar-media", "voice-fixture-peer-next");
    await expect(region.locator(".profile-badge")).toHaveText("🛰️");
  }
  await expect(page.locator(`${selfRow} .voice-inline-name`)).toHaveText("Второй пилот");
  await expect(page.locator(`${selfTile} .voice-name`)).toHaveText("Второй пилот (вы)");
  await expect(page.locator(`${selfRow} .voice-inline-name`)).not.toHaveAttribute("style", /linear-gradient/);
  expect(await stage.locator("video").evaluate((current, original) => current === original, video)).toBe(true);
  expect(await page.evaluate(() => (window as any).__CIRVO_QA__.state().selectedChannelId)).toBe("qa-voice");
});

test("voice previews use the retrieved profile without reverting a live update", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/users/qa-user-0", async route => {
    await pending;
    await route.fulfill({ json: { id: "qa-user-0", username: "qa_user_0", displayName: "Устаревший профиль",
      avatarDecoration: "frost", badgeEmoji: "🚀", avatarMediaId: "voice-fixture-peer", customStatus: "На станции" } });
  });
  const load = page.waitForRequest(request => request.url().endsWith("/users/qa-user-0"));
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const s = qa.state();
    s.members = s.members.filter((member: any) => member.userId !== "qa-user-0");
    qa.render();
  });
  await load;
  await expect(page.locator(`${peerRow} .voice-inline-name`)).toHaveText("Старое имя пилота");
  await page.evaluate(() => (window as any).__CIRVO_QA__.event({
    event: "user.updated", payload: { userId: "qa-user-0", displayName: "Актуальный профиль", avatarDecoration: "ember" },
  }));
  await expect(page.locator(`${peerRow} .voice-inline-name`)).toHaveText("Актуальный профиль");
  release();
  for (const [region, selector] of [[peerRow, ".voice-inline-name"], [peerTile, ".voice-name"]]) {
    await expect(page.locator(`${region} .avatar-deco-ember`)).toHaveAttribute("data-avatar-media", "voice-fixture-peer");
    await expect(page.locator(`${region} ${selector}`)).toHaveText("Актуальный профиль");
    await expect(page.locator(`${region} .profile-badge`)).toHaveText("🚀");
  }
  await expect(page.locator(`${peerTile} .voice-tile-custom-status`)).toHaveText("На станции");
});
