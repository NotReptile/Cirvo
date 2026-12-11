import { expect, test } from "@playwright/test";

for (const restricted of [true, false]) {
  test(`can leave during SFU setup and join another channel (${restricted ? "18+" : "regular"})`, async ({ page }) => {
    await page.context().grantPermissions(["microphone"]);
    await page.addInitScript(() => {
      let peers = 0;
      class TestPeer {
        connectionState = peers++ < 2 ? "connecting" : "connected";
        signalingState = "stable";
        localDescription = { type: "offer", sdp: "test-offer" };
        async createOffer() { return this.localDescription; }
        async setLocalDescription() {
          if (this.connectionState === "connecting") {
            Object.assign(window, { firstVoiceOfferPending: true });
            await new Promise<void>(() => {});
          }
        }
        addTrack() {}
        close() { this.connectionState = "closed"; }
      }
      Object.assign(window, { RTCPeerConnection: TestPeer });
    });

    const calls: string[] = [];
    await page.route("**/api/**", async route => {
      const { pathname, searchParams } = new URL(route.request().url());
      const method = route.request().method();
      if (pathname === "/api/v1/media/config") {
        return route.fulfill({ json: { iceServers: [], sfuUrl: "/sfu/ws" } });
      }
      if (pathname.endsWith("/voice/sfu-ticket")) {
        return route.fulfill({ json: { ticket: "synthetic-ticket" } });
      }
      if (pathname.endsWith("/voice/join")) {
        const channelId = pathname.split("/")[4];
        calls.push(`join ${channelId}`);
        return route.fulfill({ json: {
          channelId, leaseOwner: route.request().postDataJSON().leaseOwner, others: [],
          self: { userId: "qa-me", sessionId: "qa-session", membershipId: channelId,
            username: "qa_me", joinedAt: "2026-12-11T00:00:00Z" },
        } });
      }
      if (method === "DELETE" && pathname === "/api/v1/voice/session") {
        calls.push(`leave ${searchParams.get("membershipId")}`);
        return route.fulfill({ status: 204 });
      }
      return route.fulfill({ json: { items: [], item: null } });
    });
    await page.routeWebSocket("**/ws*", () => {});
    await page.routeWebSocket("**/sfu/ws*", () => {});
    await page.goto("/");
    await page.waitForFunction(() => "__CIRVO_QA__" in window);
    await page.evaluate(restricted => {
      const qa = (window as any).__CIRVO_QA__;
      qa.seed(3);
      const state = qa.state();
      const voice = state.channels.find((channel: { id: string }) => channel.id === "qa-voice");
      voice.isNsfw = restricted;
      state.channels.push({ ...voice, id: "qa-voice-next", name: "Другой голосовой", isNsfw: false });
      qa.render();
    }, restricted);

    await page.locator('[data-ch="qa-voice"]').click();
    if (restricted) await page.locator("#nsfw-accept").click();
    await page.locator("#voice-join").click();
    await page.waitForFunction(() => "firstVoiceOfferPending" in window);
    await page.locator('.voice-room [data-voice-action="leave"]').click();
    await expect.poll(() => calls).toEqual(["join qa-voice", "leave qa-voice"]);
    await expect(page.locator("#voice-join")).toBeEnabled();
    await expect(page.locator(".voice-strip")).toHaveCount(0);

    await page.locator('[data-ch="qa-voice-next"]').dblclick();
    await expect(page.locator(".voice-strip-channel")).toHaveText("Другой голосовой");
    await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.state().voiceSnapshot?.state)).toBe("active");
    await page.locator('.voice-strip [data-voice-action="leave"]').click();
    await expect.poll(() => calls).toEqual(["join qa-voice", "leave qa-voice", "join qa-voice-next", "leave qa-voice-next"]);
    await expect(page.locator(".voice-strip")).toHaveCount(0);
  });
}
