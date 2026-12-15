import { expect, test } from "@playwright/test";

const source = "qa-voice";
const destination = "qa-voice-music-next";
const bot = "qa-music-session";
const own = "qa-session";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [], actions: [] } }));
  await page.route("**/api/v1/music/config", route => route.fulfill({ json: { enabled: true } }));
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
      Object.assign((window as any).__musicTest, { wave, gain, musicTrack });
      qa.render();
      return () => { gain.gain.value = 0; };
    }, detach: () => {
      musicTrack = null;
      qa.render();
    } };
    qa.render();
  }, { source, destination, bot, own });
});

test("a listener can see the configured banner without joining and a stale response cannot override a save", async ({page}) => {
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route("**/api/v1/music/config", async route => {
    const current = ++calls;
    if (current === 2) await delayed;
    await route.fulfill({ json: {
      enabled: true, musicBotName: current === 1 ? "Atlas" : "Nova",
      musicBotBanner: current === 1 ? "wave" : current === 2 ? "spectrum" : "orbit",
    } });
  });
  const sidebar = page.locator(`[data-voice-inline-session="${bot}"]`);
  await page.evaluate(source => {
    const qa = (window as any).__CIRVO_QA__, state = qa.state();
    const snapshot = state.voiceSnapshot;
    state.voicePeekAll[source] = snapshot.participants.filter((p: any) => p.bot);
    state.voiceSnapshot = null;
    state.selectedChannelId = "qa-chat";
    (window as any).__musicTest.joinAgain = () => {
      state.voiceSnapshot = snapshot;
      state.selectedChannelId = source;
      qa.render();
    };
    qa.render();
  }, source);
  await expect(sidebar.locator("[data-music-name]")).toHaveText("Atlas");
  await sidebar.locator(".voice-inline-profile").click();
  const profile = page.locator(".music-profile");
  await expect(profile.locator(".music-banner")).toHaveAttribute("data-music-banner", "wave");
  await expect(profile.locator(".music-banner")).not.toHaveAttribute("data-playing", "");
  await expect(profile.locator("[data-music-open]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as any).__musicTest.joinAgain());
  await expect.poll(() => calls).toBe(2);
  await page.evaluate(async () => {
    const moduleUrl = "/src/app/ui/musicPlayer.ts";
    const { updateMusicIdentity } = await import(moduleUrl);
    updateMusicIdentity({musicBotName: "Nova", musicBotBanner: "orbit"});
    (window as any).__CIRVO_QA__.render();
  });
  await expect.poll(() => calls).toBe(3);
  const tile = page.locator(".music-tile .music-banner");
  await expect(tile).toHaveAttribute("data-music-banner", "orbit");
  const stale = page.waitForResponse(async response => response.url().endsWith("/api/v1/music/config")
    && (await response.json()).musicBotBanner === "spectrum");
  release();
  await (await stale).finished();
  await expect(sidebar.locator("[data-music-name]")).toHaveText("Nova");
  await sidebar.locator(".voice-inline-profile").click();
  await expect(profile.locator(".music-banner")).toHaveAttribute("data-music-banner", "orbit");
  await expect(tile).toHaveAttribute("data-music-banner", "orbit");
  await expect(profile.locator("[data-music-open]")).toBeVisible();
});

test("the Windows participant preview follows the pointer, never intercepts the drop and clears on cancellation", async ({page}) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "userAgent", {value:"Windows", configurable:true});
    (window as any).__TAURI_INTERNALS__ = {};
    (window as any).__CIRVO_QA__.render();
  });
  const self = page.locator(`[data-voice-inline-session="${own}"]`);
  const target = page.locator(`[data-ch="${destination}"]`);
  const ghost = page.locator(".voice-drag-preview");
  await expect(self).toHaveAttribute("draggable","false");
  const start = (await self.boundingBox())!;
  const end = (await target.boundingBox())!;
  for (const action of ["cancel","blur","drop"]) {
    await page.mouse.move(start.x+30,start.y+13);
    await page.mouse.down();
    await page.mouse.move(start.x+32,start.y+13);
    await expect(ghost).toHaveCount(0);
    await page.mouse.move(start.x+100,start.y+14,{steps:4});
    await expect(ghost).toContainText((await self.locator(".voice-inline-name").innerText()).trim());
    await expect(ghost.locator(".avatar-pic")).toBeVisible();
    await expect(ghost).toHaveCSS("pointer-events","none");
    const position = (await ghost.boundingBox())!;
    await page.mouse.move(end.x+20,end.y+14,{steps:3});
    expect((await ghost.boundingBox())!.x).toBeLessThan(position.x-50);
    await expect(target).toHaveClass(/voice-drop-target/);
    if (action === "cancel") await page.keyboard.press("Escape");
    if (action === "blur") await page.evaluate(()=>window.dispatchEvent(new Event("blur")));
    if (action !== "drop") await expect(ghost).toHaveCount(0);
    await page.mouse.up();
    await expect(page.locator(".voice-drag-preview,.voice-drop-target,.voice-drag-source")).toHaveCount(0);
    await expect.poll(()=>page.evaluate(()=>(window as any).__musicTest.joins)).toEqual(action === "drop" ? [destination] : []);
    if (action === "blur") await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  }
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

test("the sidebar keeps the name, badge and four voice indicators at a constant row height", async ({page}, testInfo) => {
  const person = page.locator('[data-voice-inline-session="qa-other-session"]');
  const launch = page.locator(".voice-strip .music-launch");
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    Object.assign(state.members.find((m: any) => m.userId === "qa-user-1"), {displayName: "STARLIGHT", badgeEmoji: "👀"});
    Object.assign(state.me, {displayName: "Nova"});
    qa.render();
  });
  const update = (enabled: boolean) => page.evaluate(value => {
    const qa = (window as any).__CIRVO_QA__;
    const participant = qa.state().voiceSnapshot.participants.find((p: any) => p.sessionId === "qa-other-session");
    Object.assign(participant, {selfDeafened: value, cameraOn: value, screenSharing: value});
    qa.render();
  }, enabled);
  for (const [theme, width] of [["horizon", 1280], ["horizon", 800], ["horizon", 715], ["light", 1280]] as const) {
    await page.setViewportSize({width, height: 720});
    await page.evaluate(async theme => {
      const path = "/src/app/appearance.ts";
      (await import(path)).updateAppearance({theme, panelOpacity: 25, glassBlur: 0, useThemeWallpaper: true});
    }, theme);
    await update(false);
    await expect(person.locator(".voice-inline-signals")).toHaveCount(0);
    const previous = (await person.boundingBox())!;
    await update(true);
    const icons = person.locator('.voice-inline-signals [role="img"]');
    await expect(icons).toHaveCount(4);
    await expect(person.locator(".voice-inline-name")).toHaveText("STARLIGHT");
    await expect(person.locator(".profile-badge")).toHaveText("👀");
    const sizes = await person.evaluate(row => {
      const name = row.querySelector(".voice-inline-name")!;
      const bounds = row.getBoundingClientRect();
      const badge = row.querySelector(".profile-badge")!.getBoundingClientRect();
      const statuses = [...row.querySelectorAll('.voice-inline-signals [role="img"]')].map(el => el.getBoundingClientRect());
      return {
        height: bounds.height,
        overflow: name.scrollWidth - name.clientWidth,
        fits: statuses.every(rect => rect.width >= 14 && rect.height >= 14 && rect.left >= badge.right &&
          rect.right <= bounds.right && rect.top >= bounds.top && rect.bottom <= bounds.bottom),
      };
    });
    expect(sizes.height).toBe(previous.height);
    expect(sizes.overflow, theme + " " + width).toBeLessThanOrEqual(0);
    expect(sizes.fits, theme + " " + width).toBe(true);
    await expect(launch).toHaveAccessibleName("Музыка");
    await expect(launch.locator("svg:first-child")).toBeVisible();
    await page.locator(".ch-panel").screenshot({path:testInfo.outputPath("sidebar-" + theme + "-" + width + ".png"), animations:"disabled"});
  }
});

test("music tone, silence, and removal update tile and sidebar, with separate camera and screen indicators", async ({ page }) => {
  const sidebar = page.locator(`[data-voice-inline-session="${bot}"] .voice-music-playing`);
  const tile = page.locator(`[data-voice-tile="${bot}"] .voice-music-playing`);
  const human = page.locator('[data-voice-inline-session="qa-other-session"]');
  await expect(human.locator(".voice-inline-camera")).toBeVisible();
  await expect(human.locator(".voice-inline-live")).toBeVisible();
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(human.locator(".voice-inline-live svg")).toBeVisible();
  await expect(human.locator(".voice-inline-live-label")).toBeHidden();
  await expect(human.locator(".voice-inline-live")).toHaveAttribute("aria-label", "Показывает экран");
  await expect(human.locator(".voice-inline-camera")).toHaveAccessibleName("Камера включена");
  await expect(human.locator(".voice-inline-camera")).toBeVisible();
  await expect(sidebar).toBeHidden();
  await expect(tile).toBeHidden();
  await page.evaluate(async () => {
    const fixture = (window as any).__musicTest;
    fixture.silence = await fixture.tone();
  });
  await expect(sidebar).toBeVisible();
  await expect(sidebar).toHaveAccessibleName("Музыка звучит");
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

test("music profile and gain scale work on the routed Web Audio signal", async ({page}, testInfo) => {
  const sidebar = page.locator(`[data-voice-inline-session="${bot}"]`);
  await expect(sidebar.locator("[data-music-name]")).toHaveText("Lyra");
  await expect(sidebar.locator(".music-avatar")).toBeVisible();
  await page.evaluate(async () => {
    const fixture = (window as any).__musicTest;
    let analyser: AnalyserNode | undefined;
    const connect = AudioNode.prototype.connect;
    // Measure the actual output, bypassing the speakers.
    AudioNode.prototype.connect = function(this: AudioNode, ...args: any[]) {
      if (this instanceof GainNode && args[0] === this.context.destination) {
        // Opening a profile can also initialise a UI sound. Keep the bot tap.
        if (analyser) return connect.call(this, this.context.createAnalyser());
        analyser = this.context.createAnalyser();
        fixture.firstLevel = this.gain.value;
        return connect.call(this, analyser);
      }
      return Reflect.apply(connect, this, args);
    } as typeof connect;
    fixture.peak = () => {
      if (!analyser) return -1;
      const buffer = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(buffer);
      return Math.max(...buffer);
    };
    await fixture.tone();
  });
  const peak = () => page.evaluate(() => (window as any).__musicTest.peak());
  await expect.poll(peak).toBeCloseTo(.38 ** 4, 3);
  expect(await page.evaluate(() => (window as any).__musicTest.firstLevel)).toBeCloseTo(.38 ** 4, 5);
  await page.locator(`[data-voice-tile="${bot}"]`).screenshot({path:testInfo.outputPath("lyra-tile.png")});
  await sidebar.locator(".voice-inline-profile").click();
  const profile = page.locator(".music-profile");
  await expect(profile.locator("[data-music-name]")).toHaveText("Lyra");
  await expect(profile.locator(".music-avatar")).toHaveCSS("background-image", /lyra\.svg|data:image\/svg/);
  await expect(profile.locator('.user-profile-banner [data-music-banner="vinyl"]')).toHaveCSS("background-image", /musicLyraBanner\.svg|data:image\/svg/);
  await expect(profile.getByRole("button", {name: "Заглушить для себя"})).toBeVisible();
  await profile.screenshot({path:testInfo.outputPath("lyra-profile.png"), animations: "disabled"});
  const slider = profile.locator('input[type="range"]');
  await expect(slider).toHaveValue("38");
  await slider.fill("47");
  await expect(profile.locator("output")).toHaveText("47%");
  await expect.poll(peak).toBeCloseTo(.47 ** 4, 3);
  await profile.locator("[data-music-mute]").click();
  await expect.poll(peak).toBe(0);
  await profile.locator("[data-music-mute]").click();
  await expect.poll(peak).toBeCloseTo(.47 ** 4, 3);
  await page.keyboard.press("Escape");
  await page.evaluate(async () => {
    const identity = "/src/app/ui/musicIdentity.ts";
    const {setMusicBotName} = await import(identity);
    setMusicBotName("Beat <&> Jazz");
    const appearance = "/src/app/appearance.ts";
    (await import(appearance)).updateAppearance({theme: "light"});
    const locale = "/src/app/i18n.ts";
    (await import(locale)).setLocale("en");
    (window as any).__CIRVO_QA__.render();
  });
  await expect(sidebar.locator("[data-music-name]")).toHaveText("Beat <&> Jazz");
  await sidebar.locator(".voice-inline-profile").click();
  await expect(slider).toHaveValue("47");
  await expect(profile.locator("[data-music-name]")).toHaveText("Beat <&> Jazz");
  await expect(profile.getByRole("button", {name: "Mute for me"})).toBeVisible();
  await profile.screenshot({path:testInfo.outputPath("lyra-profile-en.png"), animations: "disabled"});
  const picture = (await profile.locator(".music-avatar").boundingBox())!;
  const name = (await profile.locator("[data-music-name]").boundingBox())!;
  expect(name.x).toBeGreaterThan(picture.x + picture.width);
  expect(await profile.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThan(2);
});

test("music artwork follows real audio only in visible, animated surfaces", async ({page}, testInfo) => {
  const tile = page.locator(`[data-voice-tile="${bot}"]`);
  const sidebar = page.locator(`[data-voice-inline-session="${bot}"]`);
  const banner = tile.locator(".music-banner");
  const setBanner = (value: string) => page.evaluate(async value => {
    const identity = await import("/src/app/ui/musicIdentity.ts");
    identity.setMusicBotBanner(value);
  }, value);
  // Wait for the initial config so it cannot overwrite our test selection.
  await expect(page.locator(".music-launch:visible").first()).toBeVisible();
  await setBanner("spectrum");
  await expect(banner).toHaveAttribute("data-music-banner", "spectrum");
  const shape = () => banner.locator("path").last().evaluate(p => getComputedStyle(p).d);
  const idle = await shape();
  expect(idle).toMatch(/^path/);
  await page.evaluate(async () => {
    const fixture = (window as any).__musicTest;
    fixture.reads = 0;
    const read = AnalyserNode.prototype.getFloatFrequencyData;
    AnalyserNode.prototype.getFloatFrequencyData = function(data) {
      fixture.reads++;
      return read.call(this, data);
    };
    await fixture.tone();
    fixture.wave.frequency.value = 180;
  });
  const reads = () => page.evaluate(() => (window as any).__musicTest.reads);
  await expect.poll(reads).toBeGreaterThan(0);
  await expect.poll(shape).not.toEqual(idle);
  const peak = () => banner.evaluate(el => {
    const heights = [...(el as HTMLElement).style.getPropertyValue("--music-path").matchAll(/V(\d+)/g)]
      .map(m => Number(m[1]));
    return heights.indexOf(Math.max(...heights)) / 2;
  });
  await expect.poll(peak).toBeGreaterThanOrEqual(0);
  await expect.poll(peak).toBeLessThan(5);
  await page.evaluate(() => (window as any).__musicTest.wave.frequency.value = 5200);
  await expect.poll(peak).toBeGreaterThan(11);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(shape).toEqual(idle);
  const frozen = await reads();
  await page.waitForTimeout(350);
  expect(await reads()).toBe(frozen);
  await expect(sidebar).toHaveClass(/speaking/);
  await page.evaluate(() => (window as any).__musicTest.gain.gain.value = 0);
  await expect(tile).not.toHaveClass(/speaking/);
  await expect(sidebar).not.toHaveClass(/speaking/);
  await page.evaluate(() => (window as any).__musicTest.gain.gain.value = .3);
  await expect(tile).toHaveClass(/speaking/);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(reads).toBeGreaterThan(frozen);

  await banner.evaluate(el => (el as HTMLElement).hidden = true);
  await expect(banner).not.toHaveAttribute("data-motion-playing", "");
  const offscreen = await reads();
  await page.waitForTimeout(300);
  expect(await reads()).toBe(offscreen);
  await banner.evaluate(el => (el as HTMLElement).hidden = false);
  await expect.poll(reads).toBeGreaterThan(offscreen);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(shape).toEqual(idle);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const motion = (gifAvatars: string) => page.evaluate(async gifAvatars => {
    (await import("/src/app/appearance.ts")).updateAppearance({ gifAvatars });
  }, gifAvatars);
  await motion("never");
  await expect.poll(shape).toEqual(idle);
  await page.mouse.move(8, 8);
  await motion("hover");
  await expect.poll(shape).toEqual(idle);
  await tile.hover();
  await expect.poll(shape).not.toEqual(idle);
  await page.mouse.move(8, 8);
  await expect.poll(shape).toEqual(idle);
  await motion("smart");
  await expect.poll(shape).not.toEqual(idle);
  await page.evaluate(() => (window as any).__musicTest.wave.frequency.value = 340);
  await setBanner("wave");
  await expect(banner).toHaveAttribute("data-music-banner", "wave");
  await expect(banner).toHaveAttribute("data-playing", "");
  const wave = await shape();
  await expect.poll(shape).not.toEqual(wave);
  await sidebar.locator(".voice-inline-profile").click();
  const profile = page.locator(".music-profile");
  await expect(profile.locator(".music-banner")).toHaveAttribute("data-playing", "");
  await expect.poll(() => page.evaluate(() => {
    const live = [...document.querySelectorAll<HTMLElement>(".music-banner[data-playing]")];
    return live.length === 2 && live[0].style.getPropertyValue("--music-path") === live[1].style.getPropertyValue("--music-path");
  })).toBe(true);
  await profile.locator("[data-music-mute]").click();
  await expect(tile).not.toHaveClass(/speaking/);
  await expect(page.locator(".music-banner[data-playing]")).toHaveCount(0);
  await profile.locator("[data-music-mute]").click();
  await expect(page.locator(".music-banner[data-playing]")).toHaveCount(2);
  const deafen = (value: boolean) => page.evaluate(async value => {
    const {uiContext} = await import("/src/app/state.ts");
    uiContext._deafened = value;
    (window as any).__CIRVO_QA__.render();
  }, value);
  await deafen(true);
  await expect(page.locator(".music-banner[data-playing]")).toHaveCount(0);
  await expect(tile).not.toHaveClass(/speaking/);
  await deafen(false);
  await expect(page.locator(".music-banner[data-playing]")).toHaveCount(2);
  await page.evaluate(() => (window as any).__musicTest.gain.gain.value = 0);
  await expect(page.locator(".music-banner[data-playing]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__musicTest.musicTrack.enabled)).toBe(true);
  await page.evaluate(async () => (await import("/src/app/ui/musicIdentity.ts")).setMusicBotName("Beat <&> Jazz"));
  await setBanner("orbit");
  await expect(page.locator('[data-music-banner="orbit"]')).toHaveCount(2);
  await expect(profile.locator("[data-music-name]")).toHaveText("Beat <&> Jazz");
  await profile.screenshot({path:testInfo.outputPath("lyra-orbit.png")});
  await setBanner("unknown");
  await expect(page.locator('[data-music-banner="vinyl"]')).toHaveCount(2);
  // Remaining in the voice room while reading chat leaves only the
  // profile visible. It should still be able to render the same input.
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().selectedChannelId = "qa-chat";
    (window as any).__musicTest.gain.gain.value = .3;
    qa.render();
  });
  await expect(tile).toHaveCount(0);
  await setBanner("spectrum");
  await sidebar.locator(".voice-inline-profile").click();
  await expect(profile.locator(".music-banner")).toHaveAttribute("data-playing", "");
  await page.keyboard.press("Escape");
  await expect(profile).toHaveCount(0);
  const closed = await reads();
  await page.waitForTimeout(300);
  expect(await reads()).toBe(closed);
  await page.close();
});
