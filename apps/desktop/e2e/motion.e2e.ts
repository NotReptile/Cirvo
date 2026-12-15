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

test("speech follows a live track on blur while GIFs and decorations stay paused", async ({ page }) => {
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
  const speaker = page.locator('[data-voice-inline-session="qa-session"]');
  await expect(speaker).toHaveClass(/speaking/);
  await expect(speaker).toHaveCSS("box-shadow", "none");
  await expect(speaker).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(speaker.locator(".avatar-pic")).toHaveCSS("outline-style", "solid");
  const meter = () => page.evaluate(async () => {
    const path = "/src/app/ui/speakingState.ts";
    return (await import(path)).speakingState.speakingTimer !== null;
  });
  expect(await meter()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(types).toEqual(["image/png", "image/png"]);
  expect(await meter()).toBe(true);
  expect(await page.evaluate(() => (window as any).micFixture.track.enabled)).toBe(true);
  const speaking = page.locator(':is([data-voice-tile="qa-session"],[data-voice-inline-session="qa-session"]).speaking');
  await page.evaluate(() => (window as any).micFixture.track.enabled = false);
  await expect(speaking).toHaveCount(0);
  await page.evaluate(() => (window as any).micFixture.track.enabled = true);
  await expect(speaking).toHaveCount(2);
  await expect.poll(types).toEqual(["image/png", "image/png"]);
  await expect(speaking.locator(".avatar-pic[data-motion-playing]")).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(types).toEqual(["image/gif", "image/gif"]);
  await page.evaluate(() => (window as any).micFixture.track.enabled = false);
  await expect.poll(types).toEqual(["image/png", "image/png"]);
});

for (const mode of ["voice", "call"]) {
  test(`unfocused ${mode} follows each microphone across mute, redraw and teardown`, async ({page}) => {
    await page.evaluate(async mode => {
      const qa = (window as any).__CIRVO_QA__, state = qa.state();
      const audio = new AudioContext();
      await audio.resume();
      const source = audio.createBufferSource();
      source.buffer = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
      const samples = source.buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = Math.random() - .5;
      const stream = () => {
        const output = audio.createMediaStreamDestination();
        source.connect(output);
        if (mode === "call") {
          const video = document.createElement("canvas").captureStream(1);
          output.stream.addTrack(video.getVideoTracks()[0]);
        }
        return output.stream;
      };
      source.loop = true;
      source.start();
      const own = stream(), peer = stream(), share = stream().getAudioTracks()[0];
      const local = own.getAudioTracks()[0], remote = peer.getAudioTracks()[0];
      local.enabled = false;
      state.voiceVolumes["call-remote"] = 0;
      let joined = true;
      const manager = {
        isActive: () => joined, getLocalStream: () => joined ? own : null,
        getRemoteStream: () => joined ? peer : null,
        getRemoteVideoStream: () => null, getLocalVideoStream: () => null,
        getRemoteAudioTracks: () => ({ voice: remote, screen: share }),
      };
      if (mode === "voice") {
        const {participantVolumes} = await import("/src/call/participantVolumes.ts");
        participantVolumes.set("qa-user-1", "voice", 0);
        participantVolumes.set("qa-user-1", "screen", 0);
        state.selectedChannelId = "qa-voice";
        state.voiceSnapshot = {
          state:"active", channelId:"qa-voice", selfSessionId:"local", muted:false,
          participants:[
            {userId:state.me.id, username:state.me.username, sessionId:"local"},
            {userId:"qa-user-1", username:"qa_user_1", sessionId:"remote"},
          ],
        };
        qa.replaceVoiceManager({...manager, getSnapshot: () => state.voiceSnapshot});
      } else {
        state.callSnapshot = { state:"active", peerUserId:"qa-user-1", muted:false,
          startedAt:Date.now(), via:"direct", cameraOn:true, screenSharing:false };
        qa.replaceCallManager({...manager, getSnapshot: () => state.callSnapshot});
      }
      (window as any).speakers = { local, remote, share, close: () => {
        joined = false;
        state.voiceSnapshot = state.callSnapshot = null;
        qa.render();
        void audio.close();
      }};
      qa.render();
      window.dispatchEvent(new Event("blur"));
    }, mode);
    const self = page.locator(mode === "voice"
      ? ':is([data-voice-tile="local"],[data-voice-inline-session="local"]).speaking'
      : ".call-video-tile.self.speaking");
    const peer = page.locator(mode === "voice"
      ? ':is([data-voice-tile="remote"],[data-voice-inline-session="remote"]).speaking'
      : ":is(.call-bar-info,.call-video-tile.remote).speaking");
    await expect(peer).toHaveCount(2);
    await expect(self).toHaveCount(0);
    if (mode === "call") await expect(page.locator(".call-bar-avatar-pic")).toHaveCSS("outline-style", "solid");
    await page.evaluate(() => (window as any).__CIRVO_QA__.render());
    await expect(peer).toHaveCount(2);
    if (mode === "voice") {
      for (const flag of ["selfMuted", "serverMuted", "serverDeafened"]) {
        const suppress = (value: boolean) => page.evaluate(({ flag, value }) => {
          const qa = (window as any).__CIRVO_QA__;
          qa.state().voiceSnapshot.participants[1][flag] = value;
          qa.render();
        }, { flag, value });
        await suppress(true);
        await expect(peer).toHaveCount(0);
        await suppress(false);
        await expect(peer).toHaveCount(2);
      }
    }
    await page.evaluate(() => {
      const {local,remote} = (window as any).speakers;
      remote.enabled = false;
      local.enabled = true;
    });
    await expect(peer).toHaveCount(0);
    if (mode === "call") await expect(page.locator(".call-bar-avatar-pic")).not.toHaveCSS("outline-style", "solid");
    await expect(self).toHaveCount(mode === "voice" ? 2 : 1);
    const mute = (value: boolean) => page.evaluate(({ mode, value }) => {
      const qa = (window as any).__CIRVO_QA__;
      const state = qa.state();
      (mode === "voice" ? state.voiceSnapshot : state.callSnapshot).muted = value;
      qa.render();
    }, { mode, value });
    await mute(true);
    await expect(self).toHaveCount(0);
    await mute(false);
    await expect(self).toHaveCount(mode === "voice" ? 2 : 1);
    // Hidden and blurred are distinct. A hidden document must drop stale
    // highlights and resume from a fresh sample, with the tracks unchanged.
    const hidden = (hidden: boolean) => page.evaluate(hidden => {
      Object.defineProperty(document, "hidden", {configurable:true, value:hidden});
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    const meter = () => page.evaluate(async () => {
      const {speakingState} = await import("/src/app/ui/speakingState.ts");
      return speakingState.speakingTimer !== null;
    });
    await hidden(true);
    await expect(self).toHaveCount(0);
    expect(await meter()).toBe(false);
    expect(await page.evaluate(() => {
      const {local,remote,share} = (window as any).speakers;
      return [local.enabled,remote.enabled,share.enabled];
    })).toEqual([true,false,true]);
    await hidden(false);
    await expect(self).toHaveCount(mode === "voice" ? 2 : 1);
    await page.evaluate(() => (window as any).speakers.close());
    expect(await meter()).toBe(false);
    await page.goto("about:blank");
    await page.close();
  });
}
