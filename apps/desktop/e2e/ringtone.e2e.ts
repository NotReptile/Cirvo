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

async function openSoundSettings(page: Page) {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().modal = "settings";
    qa.state().settings.tab = "notifications";
    qa.render();
  });
  await expect(page.locator("#notif-volume")).toBeVisible();
}

test("event previews respect group volumes, local channel mute and a change of language", async ({page}, testInfo) => {
  await setup(page);
  await openSoundSettings(page);
  const styles = page.locator(".nt-style");
  await expect(styles).toHaveCount(4);
  await expect(styles.first().locator("input")).toBeChecked();
  await expect(page.locator("[data-alert-event=message]")).toBeChecked();
  await expect(page.locator("[data-alert-event=direct]")).toBeChecked();
  await page.locator(".nt-style[data-style=wooden]").click();
  await expect(styles.nth(2).locator("input")).toBeChecked();
  await page.locator("#notif-volume").fill("50");
  await page.locator("[data-group-volume=controls]").fill("40");
  await page.locator("[data-sound-group=controls]").click();
  const mic = page.locator("[data-alert-event=mute]");
  await mic.uncheck();
  const before = (await sources(page)).length;
  await page.evaluate(async () => {
    const settingsPath = "/src/app/notificationSettings.ts";
    (await import(settingsPath)).playVoiceSound("mute");
  });
  expect(await sources(page)).toHaveLength(before);
  await page.locator("[data-preview=mute]").click();
  await expect.poll(() => page.evaluate(() =>
    Math.round((window as any).ringAudio.at(-1).output.gain.value * 100))).toBe(20);
  expect(await sources(page)).toHaveLength(before + 1);
  const select = page.locator("#notif-quiet");
  const name = await select.locator('option[value="qa-voice"]').textContent();
  await page.locator(".nt-local .listbox-trigger").click();
  await page.getByRole("option", {name: name!, exact:true}).click();
  const muted = page.locator('[data-enable-channel="qa-voice"]');
  await expect(muted).toBeVisible();
  await expect(mic).not.toBeChecked();
  const current = page.locator(".settings-content-body");
  await current.screenshot({path:testInfo.outputPath("alerts-events.png")});
  await current.evaluate(node => node.scrollTop = 0);
  await current.screenshot({path:testInfo.outputPath("alerts-ru.png")});
  await page.reload();
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async () => {
    const locale = "/src/app/i18n.ts";
    (window as any).__CIRVO_QA__.seed(5);
    (await import(locale)).setLocale("en");
    const appearance = "/src/app/appearance.ts";
    (await import(appearance)).updateAppearance({theme:"light"});
  });
  await page.setViewportSize({width:820, height:710});
  await openSoundSettings(page);
  await expect(styles.nth(2)).toContainText("Wooden");
  await expect(styles.nth(2).locator("input")).toBeChecked();
  await expect(muted).toBeVisible();
  await expect(page.locator("#notif-volume")).toHaveValue("50");
  await expect(page.locator("[data-group-volume=controls]")).toHaveValue("40");
  await page.locator("[data-sound-group=controls]").press("Enter");
  await expect(mic).not.toBeChecked();
  await current.evaluate(node => node.scrollTop = 0);
  await current.screenshot({path:testInfo.outputPath("alerts-en.png")});
  expect(await current.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThan(2);
  await muted.click();
  await expect(muted).toHaveCount(0);
});

test("one sound set changes both visible selectors and the actual call, a melody override stays independent", async ({page}, testInfo) => {
  await setup(page);
  await openSoundSettings(page);
  await page.evaluate(async () => {
    const path = "/src/app/appearance.ts";
    (await import(path)).updateAppearance({theme:"horizon"});
  });
  const clip = (key: string) => page.locator(`.nt-clip[data-clip="${key}"]`);
  const message = clip("sound"), call = clip("ringtone");
  await page.locator(".nt-style[data-style=soft]").click();
  await expect(message.locator("select")).toHaveValue("chime");
  await expect(call.locator("select")).toHaveValue("soft");
  await expect(message.locator(".listbox-trigger")).toContainText("Перезвон");
  await expect(call.locator(".listbox-trigger")).toContainText("Мягкий вызов");
  await expect(page.locator(".nt-clip [data-sound-set]:visible")).toHaveCount(2);
  expect(await sources(page)).toHaveLength(1);
  await page.locator(".settings-content-body").screenshot({path:testInfo.outputPath("alerts-horizon.png")});
  await message.locator(".listbox-trigger").click();
  await page.getByRole("option", {name:"Динь",exact:true}).click();
  await expect(message.locator(".nt-reset")).toBeVisible();
  await expect(call.locator(".nt-reset")).toBeHidden();
  await expect(call.locator("select")).toHaveValue("soft");
  await message.locator(".nt-reset").click();
  await expect(message.locator(".listbox-trigger")).toContainText("Перезвон");
  await expect(message.locator(".nt-reset")).toBeHidden();
  await page.locator("#notif-ring-test").click();
  await signal(page, "call.invite", "compare");
  await expect.poll(async () => (await sources(page)).at(-1)?.loop).toBe(true);
  expect(await page.evaluate(() => {
    const records = (window as any).ringAudio;
    return records.at(-1).node.buffer === records.at(-2).node.buffer;
  })).toBe(true);
  await signal(page, "call.hangup", "compare");
});

test("custom sounds stay selectable after switching a set and reloading the client", async ({page}) => {
  await setup(page);
  await openSoundSettings(page);
  // 100 ms of silence, 8 kHz 16-bit mono PCM. Test the real importer and
  // IndexedDB without reading any files from a user's machine.
  const wave = Buffer.alloc(44 + 1600);
  wave.write("RIFF",0);
  wave.writeUInt32LE(wave.length - 8,4);
  wave.write("WAVEfmt ",8);
  wave.writeUInt32LE(16,16);
  wave.writeUInt16LE(1,20);
  wave.writeUInt16LE(1,22);
  wave.writeUInt32LE(8000,24);
  wave.writeUInt32LE(16000,28);
  wave.writeUInt16LE(2,32);
  wave.writeUInt16LE(16,34);
  wave.write("data",36);
  wave.writeUInt32LE(1600,40);
  const slots = [["notification","sound","glass"],["ring","ringtone","orbit"]] as const;
  for (const [slot,key] of slots) {
    await page.locator(`[data-audio-file="${slot}"]`).setInputFiles({name:slot+".wav",mimeType:"audio/wav",buffer:wave});
    await expect(page.locator(`[data-clip="${key}"] select`)).toHaveValue("custom");
  }
  await page.locator(".nt-style[data-style=digital]").click();
  await page.reload();
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(5));
  await openSoundSettings(page);
  for (const [slot,key,expected] of slots) {
    const clip = page.locator(`[data-clip="${key}"]`);
    await expect(clip.locator("select")).toHaveValue(expected);
    const count = (await sources(page)).length;
    await clip.locator(".listbox-trigger").click();
    await page.getByRole("option",{name:slot+".wav",exact:true}).click();
    await expect(clip.locator("select")).toHaveValue("custom");
    await expect.poll(async () => (await sources(page)).length).toBe(count+1);
    expect(await page.evaluate(() => (window as any).ringAudio.at(-1).node.buffer.duration)).toBeCloseTo(.1,2);
  }
});

test("audio styles and event previews do not overlap an incoming call", async ({page}) => {
  await setup(page);
  await openSoundSettings(page);
  await page.locator(".nt-style[data-style=soft]").click();
  await page.locator("#notif-ring-test").click();
  await expect.poll(async () => (await sources(page)).filter((source: any) => !source.ended))
    .toEqual([{loop:false, ended:false}]);
  await signal(page, "call.invite", "interrupt");
  await expect.poll(async () => (await sources(page)).filter((source: any) => !source.ended))
    .toEqual([{loop:true, ended:false}]);
  const count = (await sources(page)).length;
  await page.locator("#notif-sound-test").click();
  await page.locator("#notif-ring-test").click();
  expect(await sources(page)).toHaveLength(count);
  await signal(page, "call.hangup", "interrupt");
  await expect.poll(async () => (await sources(page)).every((source: any) => source.ended)).toBe(true);
});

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
  const readOutput = () => page.evaluate(() => {
    const active = (window as any).ringAudio.at(-1);
    return active ? [active.node.loop, Math.round(active.output.gain.value * 100)] : [];
  });
  await openSoundSettings(page);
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
