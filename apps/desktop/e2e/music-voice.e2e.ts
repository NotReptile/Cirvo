import { expect, test } from "@playwright/test";

const source = "qa-voice";
const destination = "qa-voice-music-next";
const bot = "qa-music-session";
const own = "qa-session";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [], actions: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async ({ source, destination, bot, own }) => {
    const stateModule = "/src/app/state.ts";
    const capabilityModule = "/src/app/ui/capabilities.ts";
    const { uiContext } = await import(stateModule);
    const { workspaceCapabilities } = await import(capabilityModule);
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    const state = qa.state();
    workspaceCapabilities.set("qa-ws", { mode: "known", actions: [] });
    const channel = state.channels.find((item: any) => item.id === source);
    state.channels.push({ ...channel, id: destination, name: "Другая комната", position: 500 });
    state.selectedChannelId = source;
    state.voiceSnapshot = {
      state: "active", channelId: source, selfSessionId: own, error: null,
      muted: false, cameraOn: false, screenSharing: false,
      participants: [
        { userId: "qa-me", sessionId: own, username: "qa_me", joinedAt: "2026-10-10T00:00:00Z" },
        { userId: "qa-music-user", sessionId: bot, membershipId: "qa-music-membership", username: "music", bot: "music", joinedAt: "2026-10-10T00:00:00Z" },
        { userId: "qa-user-1", sessionId: "qa-other-session", username: "qa_user_1", cameraOn: true, screenSharing: true, joinedAt: "2026-10-10T00:00:00Z" },
      ],
    };
    const joins: string[] = [];
    let musicTrack: MediaStreamTrack | null = null;
    uiContext.connState = "connected";
    qa.replaceVoiceManager({
      getSnapshot: () => state.voiceSnapshot,
      isActive: () => true,
      getLocalStream: () => null,
      getRemoteStream: () => null,
      getLocalVideoStream: () => null,
      getRemoteVideoStream: () => null,
      getRemoteAudioTracks: (sessionId: string) => ({ voice: sessionId === bot ? musicTrack : null, screen: null }),
      join: async (id: string) => { joins.push(id); },
      setPttGate: () => {},
      setDeafened: () => {},
    });
    (window as any).__musicTest = { joins, tone: async () => {
      const context = new AudioContext();
      const wave = context.createOscillator();
      const gain = context.createGain();
      const stream = context.createMediaStreamDestination();
      wave.connect(gain).connect(stream);
      wave.start();
      await context.resume();
      musicTrack = stream.stream.getAudioTracks()[0]!;
      qa.render();
      return () => { gain.gain.value = 0; };
    }, detach: () => {
      musicTrack = null;
      qa.render();
    } };
    qa.render();
  }, { source, destination, bot, own });
});

test("self-drag joins with ordinary access and music drag carries the current membership", async ({ page }) => {
  const self = page.locator(`[data-voice-inline-session="${own}"]`);
  const music = page.locator(`[data-voice-inline-session="${bot}"]`);
  const target = page.locator(`[data-ch="${destination}"]`);
  await expect(self).toHaveAttribute("draggable", "true");
  await expect(music).not.toHaveAttribute("draggable", "true");
  await self.dragTo(target);
  await expect.poll(() => page.evaluate(() => (window as any).__musicTest.joins)).toEqual([destination]);

  await page.evaluate(async () => {
    const url = "/src/app/ui/capabilities.ts";
    const { workspaceCapabilities } = await import(url);
    workspaceCapabilities.set("qa-ws", { mode: "known", actions: ["voice.move_members"] });
    (window as any).__CIRVO_QA__.render();
  });
  await expect(music).toHaveAttribute("draggable", "true");
  await page.route(`**/${source}/music/move`, route => route.fulfill({ status: 204 }));
  const request = page.waitForRequest(`**/${source}/music/move`);
  await music.dragTo(target);
  expect((await request).postDataJSON()).toEqual({ toChannelId: destination, membershipId: "qa-music-membership" });
});

test("music tone, silence, and removal update tile and sidebar, with separate camera and screen indicators", async ({ page }) => {
  const sidebar = page.locator(`[data-voice-inline-session="${bot}"] .voice-music-playing`);
  const tile = page.locator(`[data-voice-tile="${bot}"] .voice-music-playing`);
  const human = page.locator('[data-voice-inline-session="qa-other-session"]');
  await expect(human.locator(".voice-inline-camera")).toBeVisible();
  await expect(human.locator(".voice-inline-live")).toBeVisible();
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(human.locator(".voice-inline-live-dot")).toBeVisible();
  await expect(human.locator(".voice-inline-live-label")).toBeHidden();
  await expect(human.locator(".voice-inline-live")).toHaveAttribute("aria-label", "В ЭФИРЕ");
  await expect(human.locator(".voice-inline-camera")).toBeVisible();
  await expect(sidebar).toBeHidden();
  await expect(tile).toBeHidden();
  await page.evaluate(async () => {
    const fixture = (window as any).__musicTest;
    fixture.silence = await fixture.tone();
  });
  await expect(sidebar).toBeVisible();
  await expect(tile).toBeVisible();
  await page.evaluate(() => (window as any).__musicTest.silence());
  await expect(sidebar).toBeHidden();
  await expect(tile).toBeHidden();
  await page.evaluate(async () => { await (window as any).__musicTest.tone(); });
  await expect(tile).toBeVisible();
  await page.evaluate(() => (window as any).__musicTest.detach());
  await expect(sidebar).toBeHidden();
  await expect(tile).toBeHidden();
});
