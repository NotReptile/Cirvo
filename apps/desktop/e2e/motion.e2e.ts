import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
  const body = Buffer.from("47494638396101000100800000ff00000000ff21ff0b4e45545343415045322e30030100000021f904000a0000002c000000000100010000020244010021f904000a0000002c00000000010001000002024c01003b", "hex");
  await page.route("**/api/v1/**/motion", r => r.fulfill({ contentType: "image/gif", body }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(5));
});

test("existing appearance migrates once and respects explicit animation choices", async ({ page }) => {
  for (const before of ["always", "never", "hover"]) {
    await page.evaluate(value => localStorage.setItem("cirvo:appearance", JSON.stringify({
      gifAvatars: value, theme: "forest",
    })), before);
    await page.reload();
    await page.waitForFunction(() => "__CIRVO_QA__" in window);
    await page.evaluate(() => {
      const qa = (window as any).__CIRVO_QA__;
      qa.seed(5);
      qa.state().modal = "settings";
      qa.state().settings.tab = "appearance";
      qa.render();
    });
    const select = page.locator("#ap-gif-avatars");
    await expect(select).toHaveValue(before === "always" ? "smart" : before);
    await expect(page.locator("html")).toHaveAttribute("data-theme", "forest");
    await select.selectOption("always", { force: true });
    await page.reload();
    expect(await page.evaluate(async () => {
      const path = "/src/app/appearance.ts";
      return (await import(path)).getAppearance().gifAvatars;
    })).toBe("always");
  }
});

test("shared animated media follows speaking, hover, visibility, focus and reduced motion", async ({ page }) => {
  await page.evaluate(async () => {
    const path = "/src/app/ui/media.ts";
    const { hydrateMedia } = await import(path);
    const root = document.createElement("section");
    root.id = "motion-test";
    root.style.cssText = "position:fixed;inset:10px auto auto 20px;width:240px;height:540px;overflow:auto;z-index:99999";
    const avatar = '<span class="avatar-pic has-media avatar-deco-ember" data-avatar-media="motion" style="width:50px;height:50px"></span>';
    root.innerHTML = `<div class="voice-tile" style="width:100px;height:70px">${avatar}</div>
      <div class="call-bar-info">${avatar}</div>
      <div class="chat-copy">${avatar}</div>
      <div class="user-profile-avatar" style="height:55px">${avatar}</div>
      <div class="user-profile-banner" data-banner-media="motion"><div class="profile-effect profile-effect-rain"></div></div>
      <div class="attach-image" data-media-url="/api/v1/media/motion" data-full-url="/api/v1/media/motion" style="width:40px;height:40px"></div>
      <span data-emoji-media="motion" style="display:block;width:40px;height:40px"></span>
      <div style="height:600px"></div>`;
    document.body.append(root);
    hydrateMedia(root);
  });
  const root = page.locator("#motion-test");
  const tile = root.locator(".voice-tile .avatar-pic");
  const profile = root.locator(".user-profile-avatar .avatar-pic");
  const effect = root.locator(".profile-effect");
  const source = (parent: string) => root.locator(parent + " img").evaluate(async (img: HTMLImageElement) =>
    (await (await fetch(img.src)).blob()).type);
  const verify = async (parent: string, play: boolean) =>
    expect.poll(() => source(parent)).toBe(play ? "image/gif" : "image/png");
  await expect(root.locator("img")).toHaveCount(6);
  await verify(".voice-tile", false);
  await expect(tile).toHaveCSS("animation-play-state", "paused");
  await verify(".user-profile-avatar", true);
  await verify(".attach-image", true);
  await verify("[data-emoji-media]", true);
  await expect(effect).toHaveCSS("animation-play-state", "running");
  await tile.hover();
  await verify(".voice-tile", true);
  await page.mouse.move(800, 700);
  await verify(".voice-tile", false);
  const speak = (active: boolean) => root.evaluate(async (el, active) => {
    const path = "/src/app/motion.ts";
    for (const node of el.querySelectorAll(".voice-tile,.call-bar-info")) node.classList.toggle("speaking", active);
    (await import(path)).refreshProfileMotion(el);
  }, active);
  await speak(true);
  await verify(".voice-tile", true);
  await verify(".call-bar-info", true);
  await verify(".chat-copy", false);
  await expect(tile).toHaveCSS("animation-play-state", "running");
  const banner = root.locator(".user-profile-banner");
  const before = await banner.evaluate(el => el.style.backgroundImage);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await verify(".voice-tile", false);
  await verify(".user-profile-avatar", false);
  await verify(".attach-image", false);
  await verify("[data-emoji-media]", false);
  await expect(effect).toHaveCSS("animation-play-state", "paused");
  await expect(page.locator("html")).toHaveAttribute("data-wallpaper-paused", "");
  expect(await banner.evaluate(el => el.style.backgroundImage)).not.toBe(before);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await verify(".voice-tile", true);
  await speak(false);
  await verify(".voice-tile", false);
  await root.evaluate(el => el.scrollTop = el.scrollHeight);
  await verify(".user-profile-avatar", false);
  await expect(effect).toHaveCSS("animation-play-state", "paused");
  await root.evaluate(el => el.scrollTop = 0);
  await verify(".user-profile-avatar", true);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await verify(".user-profile-avatar", false);
  await expect(profile).not.toHaveAttribute("data-motion-playing", "");
  await page.evaluate(() => {
    const dialog = document.createElement("div");
    dialog.className = "dlg-backdrop";
    document.body.append(dialog);
  });
  await expect(page.locator(".dlg-backdrop")).toHaveCSS("opacity", "1");
  await page.locator(".dlg-backdrop").evaluate(el => el.remove());
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await verify(".user-profile-avatar", true);
  await root.locator(".attach-image").click();
  const full = page.locator(".lb-img:not(.loading)");
  const fullSource = () => full.evaluate(async (img: HTMLImageElement) => (await (await fetch(img.src)).blob()).type);
  await expect.poll(fullSource).toBe("image/gif");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(fullSource).toBe("image/png");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(fullSource).toBe("image/gif");
});

test("a live voice track drives the tile and sidebar and stops visual sampling in the background", async ({ page }) => {
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    const ctx = new AudioContext();
    await ctx.resume();
    const input = ctx.createBufferSource();
    input.buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const samples = input.buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() - 0.5;
    const output = ctx.createMediaStreamDestination();
    input.connect(output);
    input.loop = true;
    input.start();
    const track = output.stream.getAudioTracks()[0];
    (window as any).micFixture = { track, ctx };
    Object.assign(state.me, {avatarMediaId:"motion", avatarDecoration:"ember"});
    state.selectedChannelId = "qa-voice";
    state.voiceSnapshot = {
      state:"active", channelId:"qa-voice", selfSessionId:"qa-session", cameraOn:false,
      participants:[{userId:state.me.id, username:state.me.username, sessionId:"qa-session", joinedAt:new Date().toISOString()}],
    };
    qa.replaceVoiceManager({
      getSnapshot: () => state.voiceSnapshot, isActive: () => true,
      getLocalStream: () => output.stream, getLocalVideoStream: () => null,
      getRemoteStream: () => null, getRemoteVideoStream: () => null,
      getRemoteAudioTracks: () => ({ voice:null, screen:null }),
    });
    qa.render();
  });
  const avatars = page.locator(':is([data-voice-tile="qa-session"],[data-voice-inline-session="qa-session"]) .avatar-img');
  await expect(avatars).toHaveCount(2);
  const types = () => avatars.evaluateAll(nodes => Promise.all(nodes.map(async img =>
    (await (await fetch((img as HTMLImageElement).src)).blob()).type)));
  await expect.poll(types).toEqual(["image/gif", "image/gif"]);
  await expect(page.locator('[data-voice-inline-session="qa-session"]')).toHaveClass(/speaking/);
  await expect(page.locator('[data-voice-inline-session="qa-session"] .avatar-pic')).toHaveCSS("outline-style", "solid");
  const meter = () => page.evaluate(async () => {
    const path = "/src/app/ui/speakingState.ts";
    return (await import(path)).speakingState.speakingTimer !== null;
  });
  expect(await meter()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(types).toEqual(["image/png", "image/png"]);
  expect(await meter()).toBe(false);
  expect(await page.evaluate(() => (window as any).micFixture.track.enabled)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(types).toEqual(["image/gif", "image/gif"]);
  await page.evaluate(() => (window as any).micFixture.track.enabled = false);
  await expect.poll(types).toEqual(["image/png", "image/png"]);
});
