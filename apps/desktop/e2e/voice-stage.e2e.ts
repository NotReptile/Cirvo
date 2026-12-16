import { expect, test } from "@playwright/test";
import { join } from "node:path";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [], actions: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async () => {
    const moduleUrl = "/src/app/state.ts";
    const { uiContext } = await import(moduleUrl);
    uiContext.connState = "connected";
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(20);
    const s = qa.state();
    s.selectedChannelId = "qa-voice";
    s.me.presenceMode = "idle";
    s.me.customStatus = "Собираем команду";
    s.me.nameGradient = "#fe6688,#8866ff";
    s.voiceSnapshot = {
      state: "active", channelId: "qa-voice", selfSessionId: "qa-session", error: null,
      muted: false, cameraOn: false, screenSharing: false,
      participants: [
        { userId: "qa-me", sessionId: "qa-session", username: "qa_me", displayName: "Тестировщик", joinedAt: "2026-10-10T00:00:00Z" },
        { userId: "qa-user-0", sessionId: "peer-0", username: "qa_user_0", displayName: "Участник 0", joinedAt: "2026-10-10T00:00:00Z" },
        { userId: "qa-user-1", sessionId: "peer-1", username: "qa_user_1", displayName: "Участник 1", joinedAt: "2026-10-10T00:00:00Z" },
      ],
    };
    const remote = new MediaStream();
    (window as any).__voiceRemote = remote;
    const update = (patch: object) => { s.voiceSnapshot = { ...s.voiceSnapshot, ...patch }; qa.render(); };
    qa.replaceVoiceManager({
      getSnapshot: () => s.voiceSnapshot,
      isActive: () => s.voiceSnapshot?.state === "active",
      getLocalStream: () => null,
      getRemoteStream: () => remote,
      getLocalVideoStream: () => null,
      getRemoteVideoStream: () => remote,
      getRemoteAudioTracks: () => ({ voice: remote.getAudioTracks()[0] ?? null, screen: null }),
      updateRemoteScreenPlayout: () => {},
      toggleMute: () => update({ muted: !s.voiceSnapshot.muted }),
      setMute: (muted: boolean) => { if (s.voiceSnapshot) update({ muted }); },
      setDeafened: () => {},
      setPttGate: () => {},
      moveParticipant: async (...args: string[]) => { ((window as any).__moves ??= []).push(args); },
      toggleCamera: async () => update({ cameraOn: !s.voiceSnapshot.cameraOn }),
      toggleScreenShare: async () => update({ screenSharing: !s.voiceSnapshot.screenSharing }),
      leave: async () => { s.voiceSnapshot = null; qa.render(); },
    });
    qa.render();
  });
});

test("the author's call card keeps its still in the participant strip without another download", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1100, height: 720 });
  let requests = 0;
  await page.route("**/api/v1/media/qa-static-banner", route => {
    requests++;
    return route.fulfill({ contentType:"image/gif", body:Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==","base64") });
  });
  const setStyle = (mode: "glass" | "profile" | "banner") => page.evaluate(async style => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().me.callCard = style;
    qa.state().me.profileTheme = "#fb5e3d,#be6aff";
    qa.state().me.bannerMediaId = "qa-static-banner";
    qa.render();
  }, mode);
  const self = page.locator('[data-voice-tile="qa-session"]');
  const banner = self.locator(".voice-card-banner");
  await setStyle("glass");
  await expect(self.locator(".voice-card-wash")).toHaveCount(0);
  await setStyle("profile");
  await expect(self.locator(".voice-card-wash")).toHaveCSS("--card-start","#fb5e3d");
  await expect(banner).toHaveCount(0);
  expect(requests).toBe(0);
  expect(await self.evaluate(el => getComputedStyle(el).borderColor)).toBe(
    await page.locator('[data-voice-tile="peer-0"]').evaluate(el => getComputedStyle(el).borderColor));
  await self.evaluate(el => el.classList.add("speaking"));
  await expect(self.locator(".voice-dot")).toBeVisible();
  await page.locator(".voice-room").screenshot({path:testInfo.outputPath("profile-tile.png")});
  await self.evaluate(el => el.classList.remove("speaking"));
  await page.mouse.move(0, 0);
  await setStyle("banner");
  await expect(banner).toHaveAttribute("data-banner-loaded","qa-static-banner");
  await expect(banner).toHaveCSS("background-size", "cover");
  await expect(banner).toHaveCSS("background-position", "50% 50%");
  await expect(banner).toHaveCSS("opacity", "1");
  const mime = await banner.evaluate(async el => {
    const url = getComputedStyle(el).backgroundImage.slice(5,-2);
    return (await (await fetch(url)).blob()).type;
  });
  expect(mime).toBe("image/png");
  await expect(self.locator("video")).toHaveCount(1);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().voiceSnapshot.screenSharing = true;
    qa.render();
  });
  await expect(banner).toHaveAttribute("data-banner-loaded", "qa-static-banner");
  await expect(self.locator("[data-still-card]")).toBeVisible();
  expect(requests).toBe(1);
});

test("screen picker exposes the selected source and audio choice to pointer and keyboard", async ({page}, testInfo) => {
  const open = () => page.evaluate(async () => {
    const path = "/src/call/screenSharePicker.ts";
    const { chooseScreenSource } = await import(path);
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const ctx = canvas.getContext("2d")!;
    const gradient = ctx.createLinearGradient(0,0,160,90);
    gradient.addColorStop(0,"#262752");
    gradient.addColorStop(1,"#ec8953");
    ctx.fillStyle = gradient;
    ctx.fillRect(0,0,160,90);
    const screen = {kind:"screen", width:2560, height:1440, thumbnail:canvas.toDataURL("image/jpeg").split(",")[1]};
    (window as any).pick = chooseScreenSource([
      {...screen, id:"left", name:"1"},
      {...screen, id:"right", name:"2", width:1920, height:1080, thumbnail:""},
      {...screen, id:"desk", name:"<рабочая заметка> " + "длинное название ".repeat(8), kind:"window"},
    ],true);
  });
  const trigger = page.locator('.voice-room [data-voice-action="screen"]');
  await trigger.focus();
  await open();
  const panel = page.locator(".ssp-card");
  await expect(panel.locator(".ssp-source.selected small")).toHaveText("2560 × 1440");
  await panel.locator('[data-source-id="left"]').focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  await expect(panel.locator(".ssp-source.selected")).toHaveAttribute("data-source-id","right");
  await panel.screenshot({path:testInfo.outputPath("screen-picker.png")});
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => (window as any).pick)).toBeNull();
  await open();
  await panel.locator('[data-tab="screen"]').focus();
  await page.keyboard.press("ArrowRight");
  await expect(panel.locator(".ssp-name")).toContainText("<рабочая заметка>");
  await panel.locator("#ssp-audio").uncheck();
  await panel.locator(".ssp-confirm").click();
  const picked = await page.evaluate(() => (window as any).pick);
  expect([picked.source.id,picked.includeAudio]).toEqual(["desk",false]);
});

test("the default Cirvo picker opens only the selected app window without a system dialog", async ({page}) => {
  await page.evaluate(async () => {
    const picker = "/src/call/screenSharePicker.ts";
    const {acquireScreenShareStream, releaseScreenShare} = await import(picker);
    // Keep the real picker, WebCodecs and media track. Only the desktop
    // bridge and system chooser are substitutes in this browser test.
    const win = window as any;
    const calls: string[] = [];
    navigator.mediaDevices.getDisplayMedia = async () => {
      calls.push("system");
      throw new Error("unexpected system chooser");
    };
    const host = Object.assign(new EventTarget(), {releaseBuffer() {}});
    (win.chrome ??= {}).webview = host;
    let finishRead: (() => void) | undefined;
    const size = {width:64, height:36};
    win.__TAURI_INTERNALS__ = {invoke: async (name: string, args: any) => {
      if (name === "screen_list_sources") return [
        {...size, id:"monitor:1", kind:"screen", name:"Desktop"},
        {...size, id:"window:7", pid:13, kind:"window", name:"Notes"},
        {...size, id:"window:8", pid:17, kind:"window", name:"Game"},
      ];
      if (name.endsWith("_stream_open")) {
        calls.push(`${name} ${args.id} ${args.pid}`);
        host.dispatchEvent(Object.assign(new Event("sharedbufferreceived"), {
          additionalData: {...size, cirvoMonitor:args.token},
          getBuffer: () => new ArrayBuffer(size.width * size.height * 4),
        }));
      } else if (name === "monitor_stream_read") {
        if (calls.at(-1) === "frame") return new Promise<void>(resolve => { finishRead = resolve; });
        calls.push("frame");
        return {window:{...size, nv12:false}};
      } else if (name === "monitor_stream_close") {
        finishRead?.();
      } else if (name === "screen_capture_frame") calls.push("compatibility");
    }};
    win.shareResult = acquireScreenShareStream().then(({stream, fromTauri}: any) => {
      const [track] = stream.getVideoTracks();
      const status = {calls, fromTauri, ready:track.readyState};
      releaseScreenShare(track, null);
      return status;
    });
  });
  const chooser = page.locator(".ssp-card");
  await chooser.locator('[data-tab="window"]').click();
  await chooser.locator('[data-source-id="window:8"]').click();
  await chooser.locator("#ssp-audio").uncheck();
  await chooser.locator(".ssp-confirm").click();
  await expect(chooser).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).shareResult)).toEqual({
    fromTauri: true, ready: "live", calls: ["window_stream_open 8 17", "frame"],
  });
});

test("age-restricted voice channels warn before the preview and direct join", async ({ page }) => {
  let historyRequests = 0;
  await page.route(/\/qa-chat\/messages\?/, route => {
    historyRequests++;
    return route.fulfill({ json: { items: [] } });
  });
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    const moduleUrl = "/src/app/state.ts";
    const { uiContext } = await import(moduleUrl);
    state.voiceSnapshot = null;
    state.selectedChannelId = null;
    uiContext.voiceMgr.getSnapshot = () => ({ channelId: null, state: "idle" });
    uiContext.voiceMgr.join = async (id: string) => { ((window as any).voiceJoins ??= []).push(id); };
    state.channels = state.channels.map((channel: { id: string }) =>
      ["qa-voice", "qa-chat"].includes(channel.id) ? { ...channel, isNsfw: true } : channel);
    qa.render();
  });
  const voice = page.locator('[data-ch="qa-voice"]');
  const text = page.locator('[data-ch="qa-chat"]');
  const joins = () => page.evaluate(() => (window as any).voiceJoins ?? []);
  await expect(voice.locator(".channel-age-badge")).toHaveText("18+");
  await expect(text.locator(".channel-age-badge")).toHaveText("18+");
  await voice.dblclick();
  await expect(page.locator(".nsfw-gate h2")).toHaveText("Канал помечен 18+");
  await expect(page.locator("#voice-join")).toHaveCount(0);
  expect(await joins()).toEqual([]);
  await page.evaluate(async () => {
    const moduleUrl = "/src/app/runtime.ts";
    const { queueRender } = await import(moduleUrl);
    queueRender("voice");
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(page.locator("#nsfw-accept")).toBeVisible();
  await page.locator("#nsfw-decline").click();
  await expect(page.locator(".nsfw-gate")).toHaveCount(0);
  await voice.click();
  await page.locator("#nsfw-accept").click();
  await expect(page.locator(".channel-header .channel-age-badge")).toHaveText("18+");
  expect(await joins()).toEqual([]);
  await page.locator("#voice-join").click();
  await expect.poll(joins).toEqual(["qa-voice"]);

  await text.click();
  await expect(page.locator("#nsfw-accept")).toBeVisible();
  expect(historyRequests).toBe(0);
  await page.locator("#nsfw-accept").click();
  await expect(page.locator("#send-form")).toBeVisible();
  await expect.poll(() => historyRequests).toBe(1);
  await voice.click();
  await expect(page.locator("#voice-join")).toBeVisible();
});

test("three participants and three shares form two centered rows of landscape tiles", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const sharing of [false, true]) {
    if (sharing) await page.evaluate(() => {
      const qa = (window as any).__CIRVO_QA__;
      const voice = qa.state().voiceSnapshot;
      voice.screenSharing = true;
      for (const p of voice.participants) p.screenSharing = true;
      qa.render();
    });
    const tiles = page.locator(sharing ? ".voice-stream-grid > .voice-tile" : ".voice-tiles > .voice-tile");
    await expect(tiles).toHaveCount(3);
    const [a, b, c] = await tiles.evaluateAll(nodes => nodes.map(el => {
      const {x, y, width, height} = el.getBoundingClientRect();
      return { x: x + width / 2, y, ratio: width / height };
    }));
    expect(a.y).toBe(b.y);
    expect(c.y).toBeGreaterThan(a.y);
    expect(Math.abs(c.x - (a.x + b.x) / 2)).toBeLessThan(1);
    for (const tile of [a,b,c]) expect(tile.ratio).toBeCloseTo(16/9, 1);
    await expect(page.locator(".voice-tile-live")).toHaveCount(0);
    await page.screenshot({path:testInfo.outputPath(sharing ? "three-shares.png" : "three-people.png")});
  }
});

test("each speaker owns the background, and GIFs follow speaking, hover, focus and camera visibility", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/v1/media/card-image", route => {
    requests++;
    return route.fulfill({ contentType:"image/gif", body:Buffer.from(
      "R0lGODlhDAAIAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAADAAIAAAIEgABCBxIsKDBgwgTKlzIsGHBgAAh+QQBDAABACwAAAAADAAIAIEAAP8AAAAAAAAAAAAIEgABCBxIsKDBgwgTKlzIsGHBgAA7","base64") });
  });
  const peer = page.locator('[data-voice-tile="peer-0"]');
  const self = page.locator('[data-voice-tile="qa-session"]');
  const banner = peer.locator(".voice-card-banner");
  const source = () => banner.evaluate(async el => {
    const url = getComputedStyle(el).backgroundImage.match(/url\("(.*)"\)/)?.[1];
    return url ? (await (await fetch(url)).blob()).type : "";
  });
  const speaking = (active: boolean) => peer.evaluate(async (el, active) => {
    const url = "/src/app/motion.ts";
    el.classList.toggle("speaking", active);
    (await import(url)).refreshProfileMotion(el);
  }, active);
  await page.mouse.move(0,0);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().me.callCard = "moonlight";
    qa.event({ event: "user.updated", payload: { userId: "qa-user-0", callCard: "custom", callCardMediaId: "card-image" } });
  });
  await expect(self.locator('[data-call-card="moonlight"]')).toBeVisible();
  await expect(banner).toHaveAttribute("data-banner-loaded", "card-image");
  await expect.poll(source).toBe("image/png");
  const video = await peer.locator("video").elementHandle();
  await speaking(true);
  await expect.poll(source).toBe("image/gif");
  for (const sharing of [true, false]) {
    await page.evaluate(active => {
      const qa = (window as any).__CIRVO_QA__;
      qa.state().voiceSnapshot.screenSharing = active;
      qa.render();
    }, sharing);
    await speaking(true);
    await expect.poll(source).toBe(sharing ? "image/png" : "image/gif");
  }
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect.poll(source).toBe("image/png");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(source).toBe("image/gif");
  await speaking(false);
  await expect.poll(source).toBe("image/png");
  await peer.hover();
  await expect.poll(source).toBe("image/gif");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(source).toBe("image/png");
  await peer.locator(".voice-tile-avatar-button").click({ trial: true });
  await peer.locator(".voice-name").click({ trial: true });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const snapshot = qa.state().voiceSnapshot;
    snapshot.participants = snapshot.participants.map((p: any) => p.sessionId === "peer-0" ? { ...p, cameraOn: true } : p);
    qa.render();
  });
  await expect(banner).toHaveCount(0);
  expect(await video!.evaluate(el => el.isConnected)).toBe(true);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().voiceSnapshot.participants.find((p: any) => p.sessionId === "peer-0").cameraOn = false;
    qa.event({ event: "user.updated", payload: { userId: "qa-user-0", callCard: "glass", callCardMediaId: "" } });
  });
  await expect(peer.locator(".voice-card-wash")).toHaveCount(0);
  await expect(self.locator('[data-call-card="moonlight"]')).toBeVisible();
  expect(requests).toBe(1);
});

test("direct calls read an outside peer's public card from DMs and update it without changing audio or video", async ({ page }) => {
  const photo = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1920;
    canvas.height = 1080;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#0170a9";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL().split(",")[1];
  }), "base64");
  await page.route("**/api/v1/media/peer-photo", route => route.fulfill({ contentType: "image/png", body: photo }));
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, s = qa.state();
    s.voiceSnapshot = null;
    s.selectedChannelId = "qa-chat";
    s.dms = [{ channelId: "peer-dm", peer: {
      userId: "outside-peer", username: "other", displayName: "Луна", callCard: "banner", bannerMediaId: "peer-photo",
    } }];
    s.callSnapshot = { state: "outgoing", peerUserId: "outside-peer", muted: false, cameraOn: false, screenSharing: false };
    qa.replaceCallManager({
      getSnapshot: () => s.callSnapshot, isActive: () => s.callSnapshot.state === "active",
      getLocalStream: () => null, getRemoteStream: () => null, setDeafened: () => {}, setPttGate: () => {},
    });
    qa.render();
  });
  await expect(page.locator(".call-card .voice-card-banner")).toHaveAttribute("data-banner-loaded", "peer-photo");
  expect(await page.locator(".call-card .voice-card-banner").evaluate(async el => {
    const url = getComputedStyle(el).backgroundImage.slice(5, -2);
    const image = await createImageBitmap(await (await fetch(url)).blob());
    try { return [image.width, image.height]; } finally { image.close(); }
  })).toEqual([1280, 720]);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().callSnapshot.state = "active";
    qa.render();
  });
  const bar = page.locator(".call-bar");
  await expect(bar.locator(".voice-card-banner")).toHaveAttribute("data-banner-loaded", "peer-photo");
  const video = await page.locator("[data-call-remote]").elementHandle();
  await bar.locator("[data-call-action=mute]").click({ trial: true });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "user.updated", payload: { userId: "outside-peer", callCard: "#223366,#ee5544" } });
  });
  await expect(bar.locator(".voice-card-banner")).toHaveCount(0);
  await expect(bar.locator(".voice-card-wash")).toHaveCSS("--card-start", "#223366");
  expect(await video!.evaluate(el => el.isConnected)).toBe(true);
  await page.evaluate(() => (window as any).__CIRVO_QA__.event({
    event: "user.updated", payload: { userId: "outside-peer", callCard: "unknown-from-future-server" },
  }));
  await expect(bar.locator(".voice-card-wash")).toHaveCount(0);
});

test("voice stage fills available space and keeps controls at its bottom at every window size", async ({ page }, testInfo) => {
  for (const [width, height] of [[800, 600], [1000, 700], [1280, 800], [1920, 900]]) {
    await page.setViewportSize({ width, height });
    const boxes = await page.evaluate(() => {
      const rect = (selector: string) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, width: r.width };
      };
      return { content: rect("main.content"), room: rect(".voice-room"), body: rect(".voice-room-body"), controls: rect(".voice-room-actions"),
        strip: rect(".voice-strip"), self: rect(".user-strip"), docWidth: document.documentElement.scrollWidth };
    });
    expect(boxes.docWidth).toBeLessThanOrEqual(width);
    expect(boxes.room.bottom).toBeGreaterThanOrEqual(boxes.content.bottom - 2);
    expect(boxes.body.height).toBeGreaterThan(height * 0.45);
    expect(boxes.controls.bottom).toBeLessThanOrEqual(boxes.room.bottom);
    expect(boxes.room.bottom - boxes.controls.bottom).toBeLessThanOrEqual(26);
    expect(boxes.controls.left).toBeGreaterThanOrEqual(boxes.room.left);
    expect(boxes.controls.right).toBeLessThanOrEqual(boxes.room.right);
    expect(Math.abs(boxes.strip.bottom - boxes.self.top)).toBeLessThanOrEqual(2);
    await expect(page.locator(".voice-strip [data-voice-action=mute]")).toHaveCount(0);
    await expect(page.locator(".voice-strip [data-voice-action=leave]")).toBeVisible();
    if (width === 800 || width === 1920)
      await page.screenshot({ path: testInfo.outputPath(`voice-stage-${width}.png`) });
  }
});

test("sidebar moves voice members only with the role right and opens per-member volume", async ({ page }) => {
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    qa.capabilities.workspaceCapabilities.set("qa-ws", { mode: "known", actions: ["voice.move_members"] });
    const s = qa.state();
    const original = s.channels.find((ch: any) => ch.id === "qa-voice");
    s.channels.push({ ...original, id: "qa-voice-next", name: "Вторая комната", position: 500 });
    (window as any).__moves = [];
    qa.render();
  });

  const person = page.locator('[data-voice-inline-session="peer-0"]');
  await expect(person).toHaveAttribute("draggable", "true");
  await person.click({ button: "right" });
  await expect(page.getByRole("slider", { name: "Голос" })).toBeVisible();
  await page.keyboard.press("Escape");

  const target = page.locator('[data-ch="qa-voice-next"]');
  await person.dragTo(target);
  await expect.poll(() => page.evaluate(() => (window as any).__moves)).toEqual([
    ["qa-voice", "qa-voice-next", "peer-0"],
  ]);

  await target.click();
  await expect(page.getByRole("button", { name: "Перейти в канал" })).toBeEnabled();
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    qa.capabilities.workspaceCapabilities.set("qa-ws", { mode: "known", actions: [] });
    qa.render();
  });
  await expect(person).not.toHaveAttribute("draggable", "true");
});

test("participant menu distinguishes personal, self and server voice controls", async ({ page }) => {
  const operations: { method: string; path: string; body: any }[] = [];
  let useSfu = true;
  await page.route("**/api/v1/media/config", route => route.fulfill({ json: {
    iceServers: [], sfuUrl: useSfu ? "/sfu" : "",
  } }));
  await page.route(/\/api\/v1\/workspaces\/qa-ws\/members\/[^/]+\/voice$/, route => {
    const request = route.request();
    const userId = new URL(request.url()).pathname.split("/").at(-2);
    const method = request.method();
    const body = method === "PATCH" ? request.postDataJSON() : undefined;
    operations.push({ path: userId!, method, body });
    return route.fulfill({ json: { workspaceId: "qa-ws", userId, revision: 1,
      serverMuted: false, serverDeafened: false, ...body } });
  });
  await page.route("**/api/v1/channels/qa-voice/voice/disconnect", route => {
    const request = route.request();
    operations.push({ path: "disconnect", method: request.method(), body: request.postDataJSON() });
    return route.fulfill({ status: 204 });
  });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    qa.capabilities.workspaceCapabilities.set("qa-ws", { mode: "known", actions: [
      "channel.view", "voice.move_members", "voice.mute_members", "voice.deafen_members",
      "voice.disconnect_members", "member.manage_role",
    ] });
    for (const participant of state.voiceSnapshot.participants) {
      participant.membershipId = `membership-${participant.sessionId}`;
      participant.serverMuted = false;
      participant.serverDeafened = false;
      participant.revision = 0;
    }
    state.voiceSnapshot.participants.push({
      userId: "music", sessionId: "music-session", membershipId: "music-membership",
      bot: "music", displayName: "Музыкальный бот", username: "music", joinedAt: "2026-10-10",
    });
    state.workspaces[0].ownerId = "qa-user-1";
    state.wsRoles = [{ id: "qa-helper", code: "helper", name: "Помощник", assignable: true, position: 4, memberUserIds: [] }];
    qa.render();
  });

  const self = page.locator("#open-self-profile");
  await self.focus();
  await page.keyboard.press("Shift+F10");
  const menu = page.locator(".member-context-menu");
  await expect(menu.locator('[data-member-action="self-mute"]')).toBeVisible();
  await expect(menu.locator('[data-member-action="server-mute"]')).toBeVisible();
  await expect(menu.locator('[data-member-submenu="roles"]')).toHaveCount(0);
  await menu.locator('[data-member-action="self-mute"]').click();
  await expect(menu.locator('[data-member-action="self-mute"]')).toHaveAttribute("aria-checked", "true");
  await menu.locator('[data-member-action="server-deafen"]').click();
  await expect.poll(() => operations).toContainEqual({ path: "qa-me", method: "PATCH", body: { serverDeafened: true } });
  await expect(page.locator(".dlg-card")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(self).toBeFocused();

  await page.locator('[data-voice-tile="peer-0"]').click({ button: "right" });
  await menu.locator('[data-member-action="local-mute"]').click();
  await expect(menu.locator('[data-member-action="local-mute"]')).toHaveAttribute("aria-checked", "true");
  const personal = await page.evaluate(() => JSON.parse(localStorage.getItem("rucord.participantVolumes.v1") ?? "{}"));
  expect(personal["qa-user-0"]?.muted).toBe(true);
  const roles = menu.locator('[data-member-submenu="roles"]');
  await roles.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator('#member-context-flyout [data-role-id="qa-helper"]')).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(roles).toBeFocused();
  useSfu = false;
  await menu.locator('[data-member-action="server-mute"]').click();
  await expect(page.locator(".dlg-body")).toContainText("отключает");
  await page.locator(".dlg-cancel").click();
  expect(operations.filter(operation => operation.path === "qa-user-0")).toHaveLength(0);
  await expect(menu.locator('[data-member-action="server-mute"]')).toBeEnabled();
  await menu.locator('[data-member-action="server-mute"]').click();
  await page.locator(".dlg-confirm").click();
  await expect.poll(() => operations).toContainEqual({ path: "qa-user-0", method: "PATCH", body: { serverMuted: true } });
  await page.keyboard.press("Escape");

  await page.locator('[data-voice-tile="peer-1"]').click({ button: "right" });
  await expect(menu.locator('[data-member-action^="server-"], [data-member-action="disconnect"], [data-member-submenu]')).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.locator('[data-voice-inline-session="music-session"]').click({ button: "right" });
  await expect(menu.getByRole("slider", { name: "Громкость музыки" })).toHaveValue("38");
  await expect(menu.locator('[data-member-action^="server-"], [data-member-submenu="roles"]')).toHaveCount(0);
  await menu.locator('[data-member-action="disconnect"]').click();
  await expect.poll(() => operations).toContainEqual({ path: "disconnect", method: "POST",
    body: { userId: "music", sessionId: "music-session", membershipId: "music-membership" } });
  expect(operations.filter(operation => operation.path === "qa-user-0")).toHaveLength(1);
});

test("the move submenu opens on hover and mention edits the text draft without sending", async ({ page }) => {
  let sends = 0;
  await page.route("**/api/v1/channels/*/messages", route => {
    if (route.request().method() === "POST") sends++;
    return route.fulfill({ json: { items: [] } });
  });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    const ch = state.channels.find((item: any) => item.id === "qa-voice");
    state.channels.push({ ...ch, id: "qa-voice-next", name: "Переговорная" });
    qa.capabilities.workspaceCapabilities.set("qa-ws", { mode: "known", actions: ["voice.move_members"] });
    qa.render();
  });
  await page.locator('[data-voice-tile="peer-0"]').click({ button: "right" });
  await expect(page.locator('[data-member-action="mention"]')).toHaveCount(0);
  await page.locator('[data-member-submenu="move"]').hover();
  await expect(page.getByRole("menuitem", { name: "Переговорная" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  const draft = page.locator('#send-form textarea[name="body"]');
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().selectedChannelId = "qa-chat";
    qa.capabilities.channelCapabilities.set("qa-chat", { mode: "known", actions: ["channel.view", "message.write", "message.mention"] });
    qa.render();
  });
  await draft.fill("Проверить");
  await page.locator('[data-member-user="qa-user-0"]').click({ button: "right" });
  await page.locator('[data-member-action="mention"]').click();
  await expect(draft).toHaveValue("Проверить @qa_user_0 ");
  await expect(draft).toBeFocused();
  expect(sends).toBe(0);
  const saved = await page.evaluate(() => Object.keys(localStorage).some(key => localStorage.getItem(key) === "Проверить @qa_user_0 "));
  expect(saved).toBe(true);
});

test("participant submenus cascade beside their trigger and keep pointer and keyboard navigation", async ({ page }) => {
  await page.route("**/api/v1/workspaces/qa-ws/roles/qa-organizer/members/qa-user-0", route =>
    route.fulfill({ status: 204 }));
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    const channel = state.channels.find((item: any) => item.id === "qa-voice");
    state.channels.push(
      { ...channel, id: "qa-voice-next", name: "Переговорная" },
      { ...channel, id: "qa-voice-project", name: "Рабочая комната" },
    );
    state.wsRoles = [
      { id: "qa-organizer", code: "organizer", name: "Организаторы", assignable: true, position: 4, memberUserIds: [] },
      { id: "qa-helper", code: "helper", name: "Помощники", assignable: true, position: 3, memberUserIds: [] },
    ];
    qa.capabilities.workspaceCapabilities.set("qa-ws", { mode: "known", actions: ["voice.move_members", "member.manage_role"] });
    qa.render();
  });

  const member = page.locator('[data-voice-inline-session="peer-0"]');
  const parent = page.locator("#member-context-main");
  const flyout = page.locator("#member-context-flyout");
  const roles = parent.locator('[data-member-submenu="roles"]');
  const move = parent.locator('[data-member-submenu="move"]');
  const save = async (label: string) => {
    const directory = process.env.RUCORD_CASCADE_SCREEN_DIR;
    if (directory) await page.screenshot({ path: join(directory, `${label}.png`) });
  };
  await member.click({ button: "right" });
  await roles.hover();
  await expect(roles).toHaveAttribute("aria-expanded", "true");
  await expect(parent.getByRole("menuitem", { name: "Профиль" })).toBeVisible();
  await expect(flyout).toHaveAttribute("data-side", "right");
  const triggerBox = (await roles.boundingBox())!;
  const parentBox = (await parent.boundingBox())!;
  const flyoutBox = (await flyout.boundingBox())!;
  expect(flyoutBox.x).toBeGreaterThanOrEqual(parentBox.x + parentBox.width);
  expect(Math.abs(flyoutBox.y - triggerBox.y)).toBeLessThan(2);
  await page.mouse.move(flyoutBox.x + 40, flyoutBox.y + 16, { steps: 12 });
  await page.waitForTimeout(300);
  await expect(flyout).toBeVisible();
  await save("roles-right");
  const organizer = flyout.getByRole("menuitemcheckbox", { name: "Организаторы" });
  await organizer.click();
  await expect(organizer).toHaveAttribute("aria-checked", "true");
  await expect(organizer).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(flyout).toHaveCount(0);
  await expect(roles).toBeFocused();

  await move.hover();
  await expect(flyout.getByRole("menuitem", { name: "Переговорная" })).toBeVisible();
  await save("move-right");
  await page.mouse.move(8, 8);
  await expect(flyout).toHaveCount(0);
  await move.focus();
  await page.keyboard.press("ArrowRight");
  await expect(flyout.getByRole("menuitem", { name: "Переговорная" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(flyout.getByRole("menuitem", { name: "Рабочая комната" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(move).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(parent).toHaveCount(0);
  await expect(member.locator(".voice-inline-profile")).toBeFocused();

  for (const viewport of [{ width: 800, height: 600 }, { width: 430, height: 460 }]) {
    await page.setViewportSize(viewport);
    await member.evaluate((element, size) => element.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2, clientX: size.width - 12, clientY: size.height - 12,
    })), viewport);
    await move.hover();
    await expect(flyout).toHaveAttribute("data-side", "left");
    const mainBox = (await parent.boundingBox())!;
    const childBox = (await flyout.boundingBox())!;
    expect(childBox.x).toBeGreaterThanOrEqual(7);
    expect(childBox.x + childBox.width).toBeLessThanOrEqual(mainBox.x);
    expect(childBox.y + childBox.height).toBeLessThanOrEqual(viewport.height - 7);
    await save(`move-left-${viewport.width}`);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  }
});

test("screen sharing gets available stage space and rearranges tiles without replacing videos", async ({ page }) => {
  const result = await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const video = document.querySelector("video[data-voice-self]");
    qa.state().voiceSnapshot = { ...qa.state().voiceSnapshot, screenSharing: true };
    qa.render();
    const sameSharing = video === document.querySelector("video[data-voice-self]");
    qa.state().voiceSnapshot = { ...qa.state().voiceSnapshot, screenSharing: false };
    qa.render();
    return { sameSharing, sameAfter: video === document.querySelector("video[data-voice-self]") };
  });
  expect(result).toEqual({ sameSharing: true, sameAfter: true });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().voiceSnapshot = { ...qa.state().voiceSnapshot, screenSharing: true };
    qa.render();
  });
  for (const [width, height] of [[800, 600], [1920, 900]]) {
    await page.setViewportSize({ width, height });
    const primary = (await page.locator(".voice-primary").boundingBox())!;
    const body = (await page.locator(".voice-room-body").boundingBox())!;
    expect(primary.height).toBeGreaterThan(body.height * 0.55);
    expect(primary.width).toBeGreaterThan(body.width * 0.95);
    await expect(page.locator('.voice-room-actions [data-voice-action="screen"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('.voice-room-actions [data-voice-action="camera"]')).toBeEnabled();
  }
});

test("stage and self-strip audio controls stay synchronized and preserve remote video identity", async ({ page }) => {
  const icons = page.locator('[data-voice-inline-session="qa-session"] .voice-tile-audio-status');
  const self = page.locator('[data-voice-tile="qa-session"]');
  const peer = page.locator('[data-voice-tile="peer-0"]');
  const border = (tile: typeof self) => tile.evaluate(el => getComputedStyle(el).borderTopColor);
  expect(await border(self)).toBe(await border(peer));
  await expect(icons).toHaveCount(0);
  await expect(page.locator('[data-voice-action="mute"]')).toHaveCount(2);
  await expect(page.locator('[data-voice-action="deafen"]')).toHaveCount(2);
  await page.evaluate(() => { (window as any).__keptVideo = document.querySelector('video[data-voice-peer="peer-0"]'); });
  await page.locator('.voice-room-actions [data-voice-action="mute"]').click();
  await expect(page.locator('[data-voice-action="mute"][aria-pressed="true"]')).toHaveCount(2);
  await page.locator('.user-strip [data-voice-action="mute"]').click();
  await expect(page.locator('[data-voice-action="mute"][aria-pressed="false"]')).toHaveCount(2);
  await page.locator('.user-strip [data-voice-action="deafen"]').click();
  await expect(icons).toHaveCount(2);
  await expect(self.locator(".voice-tile-audio-status")).toHaveCount(2);
  await expect(page.locator('[data-voice-action="deafen"][aria-pressed="true"]')).toHaveCount(2);
  await expect(page.locator('[data-voice-action="mute"][aria-pressed="true"]')).toHaveCount(2);
  // Звук участников идёт через remoteAudioRouter, поэтому <video> всегда без звука,
  // а «наушники» глушат именно маршрутизатор.
  const routerDeafened = () => page.evaluate(async () => {
    const m = await import("/src/call/remoteAudio.ts");
    return (m.remoteAudioRouter as any).deafened as boolean;
  });
  const videoMuted = () => page.locator('video[data-voice-peer="peer-0"]').evaluate((el: HTMLVideoElement) => el.muted);
  expect(await routerDeafened()).toBe(true);
  expect(await videoMuted()).toBe(true);
  await page.locator('.voice-room-actions [data-voice-action="deafen"]').click();
  await expect(icons).toHaveCount(0);
  await expect(page.locator('[data-voice-action="deafen"][aria-pressed="false"]')).toHaveCount(2);
  await expect(page.locator('[data-voice-action="mute"][aria-pressed="false"]')).toHaveCount(2);
  await page.locator('.user-strip [data-voice-action="mute"]').click();
  await page.locator('.user-strip [data-voice-action="deafen"]').click();
  await expect(icons).toHaveCount(2);
  await page.locator('.user-strip [data-voice-action="deafen"]').click();
  await expect(icons).toHaveCount(1);
  await expect(page.locator('[data-voice-action="mute"][aria-pressed="true"]')).toHaveCount(2);
  expect(await routerDeafened()).toBe(false);
  expect(await videoMuted()).toBe(true);
  await page.evaluate(() => {
    (window as any).__CIRVO_QA__.event({ event: "presence.updated", payload: { userId: "qa-user-0", mode: "dnd", customStatus: "Занят" } });
  });
  await expect(page.locator('[data-voice-tile="peer-0"] .voice-tile-custom-status')).toHaveText("Занят");
  const media = await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    for (let i = 0; i < 5; i++) qa.render();
    const current = document.querySelector('video[data-voice-peer="peer-0"]') as HTMLVideoElement;
    const ids = [...document.querySelectorAll("[id]")].map(el => el.id);
    return { same: current === (window as any).__keptVideo, sameStream: current.srcObject === (window as any).__voiceRemote,
      duplicateIds: ids.filter((id, i) => ids.indexOf(id) !== i) };
  });
  expect(media).toEqual({ same: true, sameStream: true, duplicateIds: [] });
  await expect(page.locator('[data-voice-tile="qa-session"] .voice-tile-placeholder')).toContainText("Собираем команду");
  await expect(page.locator('[data-voice-tile="peer-0"] .voice-tile-placeholder')).toContainText("Занят");
  expect(await page.locator('[data-voice-tile="qa-session"] .voice-name').getAttribute("style")).toContain("linear-gradient");
});

test("voice avatar and name open the participant profile without replacing video", async ({ page }) => {
  await page.route("**/api/v1/users/qa-user-0", route => route.fulfill({ json: {
    id: "qa-user-0", username: "qa_user_0", displayName: "Участник 0", presenceMode: "idle", customStatus: "Отошёл", bio: "Профиль участника",
  } }));
  await page.evaluate(() => { (window as any).__keptVideo = document.querySelector('video[data-voice-peer="peer-0"]'); });
  await page.locator('[data-voice-tile="peer-0"] .voice-name').click();
  await expect(page.locator(".user-profile-popup")).toBeVisible();
  await expect(page.locator(".user-profile-popup")).toContainText("Участник 0");
  expect(await page.evaluate(() => (window as any).__keptVideo === document.querySelector('video[data-voice-peer="peer-0"]'))).toBe(true);
  await page.keyboard.press("Escape");
  await page.locator('[data-voice-tile="peer-0"] .voice-tile-avatar-button').click();
  await expect(page.locator(".user-profile-popup")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".member-sidebar")).toHaveCount(0);
  await expect(page.locator(".user-strip-actions button")).toHaveCount(3);
  await page.locator("#open-ws-menu").click();
  await page.locator("#open-admin").click();
  await expect(page.locator(".admin-modal")).toBeVisible();
});

test("switching text channels leaves a compact connection panel and functioning disconnect", async ({ page }) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().selectedChannelId = "qa-chat";
    qa.render();
  });
  await expect(page.locator(".voice-room")).toHaveCount(0);
  await expect(page.locator(".voice-strip")).toBeVisible();
  await expect(page.locator('.user-strip [data-voice-action="mute"]')).toBeVisible();
  await page.locator('.voice-strip [data-voice-action="leave"]').click();
  await expect(page.locator(".voice-strip")).toHaveCount(0);
});

test("direct-call audio controls share one state between call bar and self strip", async ({ page }, testInfo) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, s = qa.state();
    s.voiceSnapshot = null;
    s.selectedChannelId = "qa-chat";
    s.callSnapshot = { state: "active", peerUserId: "qa-user-0", muted: false, cameraOn: false, screenSharing: false,
      startedAt: Date.now(), via: "direct" };
    const audio = new AudioContext();
    const remote = audio.createMediaStreamDestination().stream;
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const context = canvas.getContext("2d")!;
    const local = canvas.captureStream(12);
    const timer = window.setInterval(() => {
      context.fillStyle = "#338877";
      context.fillRect(0, 0, canvas.width, canvas.height);
    }, 80);
    const update = (patch: object) => { s.callSnapshot = { ...s.callSnapshot, ...patch }; qa.render(); };
    qa.replaceCallManager({
      getSnapshot: () => s.callSnapshot, isActive: () => s.callSnapshot?.state === "active",
      getLocalStream: () => local, getRemoteStream: () => remote,
      toggleMute: () => update({ muted: !s.callSnapshot.muted }), setMute: (muted: boolean) => update({ muted }),
      setDeafened: () => {},
      setPttGate: () => {},
      hangup: () => {
        window.clearInterval(timer);
        for (const track of [...local.getTracks(), ...remote.getTracks()]) track.stop();
        void audio.close();
        s.callSnapshot = null;
        qa.render();
      },
    });
    qa.render();
  });
  await expect(page.locator('[data-call-action="mute"]')).toHaveCount(2);
  await expect(page.locator('[data-call-action="deafen"]')).toHaveCount(2);
  await expect(page.locator(".call-video-tile.self")).toBeVisible();
  await page.locator(".call-bar").screenshot({path:testInfo.outputPath("direct-toolbar.png")});
  await expect.poll(() => page.locator("video[data-call-self]").evaluate((video: HTMLVideoElement) => {
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.videoWidth !== 160) return false;
    const pixel = document.createElement("canvas").getContext("2d")!;
    pixel.drawImage(video, 0, 0, 1, 1);
    const [red, green] = pixel.getImageData(0, 0, 1, 1).data;
    return green > red + 50;
  })).toBe(true);
  await expect(page.locator(".call-video-tile.remote")).toBeHidden();
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().callSnapshot.screenSharing = true;
    qa.render();
    window.dispatchEvent(new Event("blur"));
  });
  await expect(page.locator(".call-video-tile.self .voice-preview-paused")).toBeVisible();
  await expect.poll(() => page.locator("video[data-call-self]").evaluate((v: HTMLVideoElement) => !v.srcObject && v.paused)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => page.locator("video[data-call-self]").evaluate((v: HTMLVideoElement) => v.videoWidth === 160 && !v.paused)).toBe(true);
  const slots = await page.evaluate(() => (window as any).__CIRVO_QA__.media.audioSlotIds() as string[]);
  expect(slots.filter(id => id.startsWith("call:"))).toHaveLength(1);
  await page.locator(".call-bar-info").click({ button: "right" });
  await expect(page.locator('input[data-volume-kind="call"]')).toBeVisible();
  await page.locator("[data-voice-volume-reset]").click();
  await expect(page.locator('input[data-volume-kind="call"]')).toHaveCount(0);
  await page.locator('.user-strip [data-call-action="mute"]').click();
  await expect(page.locator('[data-call-action="mute"][aria-pressed="true"]')).toHaveCount(2);
  await page.locator('.call-bar [data-call-action="mute"]').click();
  await expect(page.locator('[data-call-action="mute"][aria-pressed="false"]')).toHaveCount(2);
  await page.locator('.call-bar [data-call-action="deafen"]').click();
  await expect(page.locator('[data-call-action="deafen"][aria-pressed="true"]')).toHaveCount(2);
  expect(await page.locator("video[data-call-remote]").evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);
  await page.locator('.user-strip [data-call-action="deafen"]').click();
  await expect(page.locator('[data-call-action="deafen"][aria-pressed="false"]')).toHaveCount(2);
  await expect(page.locator('[data-call-action="mute"][aria-pressed="false"]')).toHaveCount(2);
  expect(await page.locator("video[data-call-remote]").evaluate((el: HTMLVideoElement) => el.muted)).toBe(true);
  await page.locator("#call-hangup").click();
  await expect(page.locator('[data-call-action="mute"]')).toHaveCount(0);
});

test("the screen panel shares presets with the call bar and shows the cap and preferred codec", async ({ page }) => {
  const quality = page.locator('.voice-room-actions [role="combobox"]');
  await quality.click();
  await page.getByRole("option", { name: "1440p60" }).click();
  await page.locator("#open-profile").click();
  await page.locator('[data-settings-tab="voice"]').click();
  await page.locator("#vs-tab-share").click();
  const summary = page.locator(".share-hero");
  await expect(page.locator("#vs-ss-preset-1440p60")).toBeChecked();
  await expect(summary).toContainText("2560 × 1440");
  await expect(summary).toContainText("60 FPS · до 18 Мбит/с");
  await expect(page.locator("#share-codec-hint")).toHaveText("1440p · 60 FPS · в приоритете VP9");
  await expect(page.locator("#share-priority-hint")).toContainText("детали");
  const settings = page.locator(".share-layout");
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 720 });
    const config = await settings.locator(".share-config").boundingBox();
    const plan = await settings.locator(".share-plan").boundingBox();
    if (width === 1280) expect(plan!.x).toBeGreaterThan(config!.x + config!.width);
    else expect(plan!.y).toBeGreaterThan(config!.y + config!.height);
    expect(await settings.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await settings.getByText("1080p60", { exact:true }).click();
  await expect(summary).toContainText("1920 × 1080");
  await expect(summary).toContainText("60 FPS · до 10 Мбит/с");
  await expect(page.locator("#share-codec-hint")).toContainText("H.264");
  const preset = page.locator("#vs-ss-preset-1080p60");
  await preset.press("ArrowLeft");
  await expect(page.locator("#vs-ss-preset-1080p30")).toBeFocused();
  await expect(summary).toContainText("30 FPS · до 6 Мбит/с");
  await expect(page.locator("#share-codec-hint")).toHaveText("1080p · 30 FPS · кодек подберёт WebRTC");
  await settings.getByText("VP8", { exact:true }).click();
  await settings.getByText("Плавность", { exact:true }).click();
  await settings.getByText("Системный выбор", { exact:true }).click();
  await settings.getByText("4K30", { exact:true }).click();
  await expect(summary).toContainText("3840 × 2160");
  await expect(page.locator("#share-priority-hint")).toContainText("движении");
  await expect(page.locator("#share-codec-hint")).toContainText("VP8");
  await expect(page.locator("#share-capture-hint")).toContainText("Windows");
  await page.locator(".settings-close").click();
  await expect(quality).toContainText("4K30");
  expect(await page.evaluate(() => localStorage.getItem("cirvo:screenShareQuality"))).toBe("4k30");
});

for (const active of ["voiceMgr", "callMgr"] as const) {
  test(`changing the screen preset updates only the current ${active} share without recapture`, async ({ page }) => {
    await page.locator("#open-profile").click();
    await page.locator('[data-settings-tab="voice"]').click();
    await page.locator("#vs-tab-share").click();
    await page.locator("#vs-ss-preset-1080p30").check();
    await page.evaluate(async which => {
      const url = "/src/app/state.ts";
      const { uiContext } = await import(url);
      const updates: unknown[] = (window as any).__presetUpdates = [];
      for (const key of ["voiceMgr", "callMgr"]) {
        const mgr = uiContext[key];
        const previous = mgr.getSnapshot.bind(mgr);
        mgr.getSnapshot = () => ({ ...previous(), screenSharing: key === which });
        mgr.applyScreenShareQuality = async (value: object) => { updates.push([key, value]); };
        mgr.toggleScreenShare = async () => { updates.push("recapture"); };
      }
    }, active);
    await page.locator("#vs-ss-preset-1440p60").check();
    await expect(page.locator(".share-hero")).toContainText("2560 × 1440");
    await page.locator("#vs-ss-preset-1440p60").check();
    expect(await page.evaluate(() => (window as any).__presetUpdates)).toEqual([
      [active, { width: 2560, height: 1440, frameRate: 60, maxBitrate: 18_000_000 }],
    ]);
  });
}

test("stream tiles can be pinned, unpinned and expanded after switching layouts", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    for (const peer of qa.state().voiceSnapshot.participants.slice(1)) peer.screenSharing = true;
    const source = document.createElement("canvas");
    (window as any).__voiceRemote.addTrack(source.captureStream(12).getVideoTracks()[0]);
    qa.render();
  });
  await expect(page.locator(".voice-stream-grid .sharing")).toHaveCount(2);
  const pin = page.locator('[data-voice-pin="peer-1"]');
  await pin.click();
  await expect(pin).toHaveAttribute("aria-pressed", "true");
  await pin.click();
  await expect(page.locator(".voice-stream-grid .sharing")).toHaveCount(2);
  await page.locator('[data-voice-stream="peer-1"] [data-voice-fs]').click();
  await expect(page.locator('[data-voice-fullscreen="screen:peer-1"]')).toBeVisible();
  await page.locator("[data-voice-fs-exit]").click();
  await expect(page.locator("[data-voice-fullscreen]")).toHaveCount(0);
  const quality = page.locator('.voice-room-actions [role="combobox"]');
  if (await page.evaluate(() => (window as any).__CIRVO_QA__.state().voiceSnapshot.screenSharing)) {
    await expect(quality).toHaveCount(0);
    await page.locator('.voice-room-actions [data-voice-action="screen"]').click();
  }
  const presets = await page.locator(".screen-quality-select option").allTextContents();
  expect(presets.length).toBeGreaterThan(1);
  for (const preset of presets) {
    await quality.click();
    await page.getByRole("option", { name: preset, exact: true }).click();
    await expect(quality).toContainText(preset);
  }
});
