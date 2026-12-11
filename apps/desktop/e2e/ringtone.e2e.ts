import { expect, test, type Page } from "@playwright/test";

test.use({ screenshot: "off", launchOptions: { args: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"] } });

async function setup(page: Page) {
  await page.addInitScript(() => {
    const recordings: {
      node: AudioBufferSourceNode;
      analyzer: AnalyserNode;
      output?: GainNode;
      startedAt: number;
      ended: boolean;
    }[] = [];
    const createBufferSource = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function () {
      const source = createBufferSource.call(this);
      const analyzer = this.createAnalyser();
      const silencer = this.createGain();
      silencer.gain.value = 0;
      analyzer.connect(silencer).connect(this.destination);
      const recording: (typeof recordings)[number] = { node: source, analyzer, startedAt: 0, ended: false };
      const connect = source.connect.bind(source);
      source.connect = ((target: AudioNode) => {
        connect(analyzer);
        if (target instanceof GainNode) recording.output = target;
        return connect(target);
      }) as AudioNode["connect"];
      const start = source.start.bind(source);
      source.start = (...args) => { recording.startedAt = this.currentTime; start(...args); };
      source.addEventListener("ended", () => { recording.ended = true; });
      recordings.push(recording);
      return source;
    };
    (window as any).ringAudio = recordings;
  });
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/media/config", route => route.fulfill({ json: { iceServers: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(20);
    qa.render();
    const statePath = "/src/app/state.ts";
    const { uiContext } = await import(statePath);
    const busy: string[] = [];
    const send = uiContext.realtimeClient.send.bind(uiContext.realtimeClient);
    uiContext.realtimeClient.send = (event: string, payload: any) => {
      if (event === "call.hangup" && payload.reason === "busy") busy.push(payload.call_id);
      return send(event, payload);
    };
    (window as any).ringQa = {
      state: () => uiContext.callMgr.getSnapshot().state,
      signal: (event: string, id: string) => uiContext.callMgr.onRealtimeEvent({ event, payload: {
        call_id: id, from_user_id: "qa-user-0", from_session_id: "peer-session", reason: "cancelled",
      } }),
      busy,
    };
  });
}

const signal = (page: Page, event: string, id: string) => page.evaluate(([event, id]) =>
  (window as any).ringQa.signal(event, id), [event, id]);

const sources = (page: Page) => page.evaluate(() => (window as any).ringAudio.map((r: any) => ({
  loop: r.node.loop, ended: r.ended,
})));

test("the incoming ringing sounds, pauses and repeats once per call, then stops on reject, cancel and accept", async ({ page }) => {
  await setup(page);
  await signal(page, "call.invite", "reject-me");
  await expect(page.locator("#call-reject")).toBeVisible();
  const signalPeaks = await page.evaluate(async () => {
    const record = (window as any).ringAudio[0];
    const begin = record.startedAt;
    const frame = new Float32Array(512);
    record.analyzer.fftSize = frame.length;
    const peaks = { first: 0, pause: 0, repeat: 0 };
    while (record.node.context.currentTime - begin < 3.2) {
      const elapsed = record.node.context.currentTime - begin;
      record.analyzer.getFloatTimeDomainData(frame);
      const peak = frame.reduce((value, sample) => Math.max(value, Math.abs(sample)), 0);
      if (elapsed < 0.55) peaks.first = Math.max(peaks.first, peak);
      if (elapsed > 1 && elapsed < 2) peaks.pause = Math.max(peaks.pause, peak);
      if (elapsed > 2.8) peaks.repeat = Math.max(peaks.repeat, peak);
      await new Promise(resolve => setTimeout(resolve, 18));
    }
    return peaks;
  });
  expect(signalPeaks.first).toBeGreaterThan(0.15);
  expect(signalPeaks.pause).toBeLessThan(0.0001);
  expect(signalPeaks.repeat).toBeGreaterThan(0.1);
  await signal(page, "call.invite", "reject-me");
  await page.evaluate(async () => {
    const settingsPath = "/src/app/notificationSettings.ts";
    const { previewRingtone } = await import(settingsPath);
    previewRingtone("soft");
    (window as any).__CIRVO_QA__.render();
  });
  expect(await page.evaluate(() => (window as any).ringQa.busy)).toEqual([]);
  expect(await sources(page)).toEqual([{ loop: true, ended: false }]);
  await page.locator("#call-reject").click();
  await expect.poll(() => sources(page)).toEqual([{ loop: true, ended: true }]);

  await signal(page, "call.invite", "cancel-me");
  await expect.poll(async () => (await sources(page)).at(-1)).toEqual({ loop: true, ended: false });
  await signal(page, "call.hangup", "cancel-me");
  await expect.poll(async () => (await sources(page)).at(-1)).toEqual({ loop: true, ended: true });

  await signal(page, "call.invite", "accept-me");
  await page.locator("#call-accept").click();
  // The offer has not arrived yet, so the real call manager is still waiting for SDP.
  await expect.poll(() => page.evaluate(() => (window as any).ringQa.state())).toBe("connecting");
  await expect.poll(async () => (await sources(page)).at(-1)).toEqual({ loop: true, ended: true });
  expect(await sources(page)).toHaveLength(3);
  await signal(page, "call.hangup", "accept-me");
});

test("the notification volume controls notification previews and ringing, including while a call is ringing", async ({ page }) => {
  await setup(page);
  const showNotifications = () => page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().modal = "settings";
    qa.state().settings.tab = "notifications";
    qa.render();
  });
  const readOutput = () => page.evaluate(() => {
    const active = (window as any).ringAudio.at(-1);
    return active ? [active.node.loop, Math.round(active.output.gain.value * 100)] : [];
  });
  await showNotifications();
  const volume = page.locator("#notif-volume");
  await volume.fill("32");
  await expect(page.locator("#notif-volume-val")).toHaveText("32%");
  await page.locator("#notif-sound-test").click();
  await expect.poll(readOutput).toEqual([false, 32]);
  await signal(page, "call.invite", "volume-check");
  await expect.poll(readOutput).toEqual([true, 32]);
  await volume.fill("0");
  await expect.poll(readOutput).toEqual([true, 0]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("cirvo:notifications")!).volume)).toBe(0);
  await signal(page, "call.hangup", "volume-check");
});

test("DND and the ringtone setting silence incoming calls without rejecting them", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => { (window as any).__CIRVO_QA__.state().me.presenceMode = "dnd"; });
  await signal(page, "call.invite", "quiet-dnd");
  await expect(page.locator("#call-accept")).toBeVisible();
  expect(await sources(page)).toEqual([]);
  await signal(page, "call.hangup", "quiet-dnd");
  await page.evaluate(async () => {
    const settingsPath = "/src/app/notificationSettings.ts";
    const { updateNotificationSettings } = await import(settingsPath);
    (window as any).__CIRVO_QA__.state().me.presenceMode = "online";
    updateNotificationSettings({ ringtoneEnabled: false });
  });
  await signal(page, "call.invite", "quiet-muted");
  await expect(page.locator("#call-accept")).toBeVisible();
  expect(await sources(page)).toEqual([]);
  await page.evaluate(async () => {
    const settingsPath = "/src/app/notificationSettings.ts";
    const { updateNotificationSettings } = await import(settingsPath);
    updateNotificationSettings({ ringtoneEnabled: true });
    (window as any).__CIRVO_QA__.render();
  });
  await expect.poll(() => sources(page)).toEqual([{ loop: true, ended: false }]);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().me.presenceMode = "dnd";
    qa.render();
  });
  await expect.poll(() => sources(page)).toEqual([{ loop: true, ended: true }]);
  await expect(page.locator("#call-accept")).toBeVisible();
  await signal(page, "call.hangup", "quiet-muted");
});
