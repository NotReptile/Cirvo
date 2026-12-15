import { expect, test } from "@playwright/test";

const local = '[data-voice-stream="self"]';
const peer = '[data-voice-stream="peer"]';
const fullscreen = "[data-voice-fs]";
const pip = "[data-voice-pip]";
const fullscreenView = "[data-voice-fullscreen]";
const fullscreenExit = "[data-voice-fs-exit]";

test("the browser can present and close the selected share in its own picture-in-picture window", async ({page}) => {
  test.skip(!(await page.evaluate(() => document.pictureInPictureEnabled)), "Browser PiP unavailable");
  const tile = page.locator(peer);
  const audioHolder = page.locator("audio").filter({visible: false});
  await expect(audioHolder).toHaveCount(1);
  const held = await audioHolder.elementHandle();
  await expect.poll(() => tile.locator("video").evaluate(v => (v as HTMLVideoElement).readyState)).toBeGreaterThan(1);
  await tile.hover();
  await tile.locator(pip).click();
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.getAttribute("data-pip-source"))).toBe("peer");
  await expect(tile.getByRole("status")).toHaveText("Демонстрация открыта в отдельном окне");
  await expect(tile.locator("video")).toBeHidden();
  expect(await tile.locator("video").evaluate(v => (v as HTMLVideoElement).srcObject)).toBeNull();
  expect(await page.evaluate(() => (document.pictureInPictureElement as HTMLVideoElement).muted)).toBe(true);
  expect(await audioHolder.evaluate((el, original) => el === original && (el as HTMLAudioElement).muted, held)).toBe(true);
  expect(await page.evaluate(() => ((document.pictureInPictureElement as HTMLVideoElement).srcObject as MediaStream).getAudioTracks())).toEqual([]);
  await page.locator('[data-ch="qa-chat"]').click();
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.getAttribute("data-pip-source"))).toBe("peer");
  await page.evaluate(() => document.exitPictureInPicture());
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement)).toBeNull();
  await page.locator('[data-ch="qa-voice"]').click();
  await expect(tile.locator("video")).toBeVisible();
  expect(await audioHolder.evaluate((el, original) => el === original, held)).toBe(true);
  await expect.poll(() => tile.locator("video").evaluate(v => !!(v as HTMLVideoElement).srcObject)).toBe(true);
});

test("the Cirvo popup names the selected share and receives only the video track", async ({ page }) => {
  const tile = page.locator(peer);
  await expect.poll(() => tile.locator("video").evaluate(v => (v as HTMLVideoElement).readyState)).toBeGreaterThan(1);
  await page.evaluate(() => {
    // Let Chromium exercise the desktop frontend. The Windows shell supplies the topmost window.
    const originalAgent = navigator.userAgent;
    const open = window.open;
    Object.defineProperty(navigator, "userAgent", { value: "Windows", configurable: true });
    const desktop = window as Window & { __TAURI_INTERNALS__?: object };
    desktop.__TAURI_INTERNALS__ = {};
    window.open = (...args) => {
      delete desktop.__TAURI_INTERNALS__;
      Object.defineProperty(navigator, "userAgent", { value: originalAgent, configurable: true });
      window.open = open;
      return open.apply(window, args);
    };
  });
  const pendingPopup = page.waitForEvent("popup");
  await tile.hover();
  await tile.locator(pip).click();
  const popup = await pendingPopup;
  await expect(popup).toHaveTitle("Демонстрация экрана · Мария — Cirvo");
  await expect(popup.locator("[data-pip-caption]")).toHaveText("Мария");
  await expect(popup.locator("[data-pip-live]")).toHaveCount(0);
  await expect(popup.getByRole("button")).toHaveCount(1);
  await expect.poll(() => popup.locator("video").evaluate(v => (v as HTMLVideoElement).videoWidth)).toBeGreaterThan(0);
  expect(await popup.locator("video").evaluate(v => {
    const stream = (v as HTMLVideoElement).srcObject as MediaStream;
    return stream.getTracks().map(track => track.kind);
  })).toEqual(["video"]);
  await expect(tile.getByRole("status")).toHaveText("Демонстрация открыта в отдельном окне");
  await page.locator('[data-ch="qa-chat"]').click();
  expect(popup.isClosed()).toBe(false);
  const closed = popup.waitForEvent("close");
  await popup.getByRole("button", { name: "Вернуть демонстрацию в канал" }).click();
  await closed;
  await page.locator('[data-ch="qa-voice"]').click();
  await expect(tile.locator("video")).toBeVisible();
});

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [], actions: [] } }));
  await page.route(/\/api\/v1\/channels\/qa-chat\/messages(?:\?.*)?$/, route => route.fulfill({ json: { items: [
    { id: "preview-chat-2", channelId: "qa-chat", authorId: "qa-me", body: "Обсудим детали в чате.", createdAt: "2026-10-10T12:04:00Z" },
    { id: "preview-chat-1", channelId: "qa-chat", authorId: "qa-user-0", body: "Вижу демонстрацию. Я на связи.", createdAt: "2026-10-10T12:02:00Z" },
  ] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async () => {
    const stateUrl = "/src/app/state.ts";
    const { uiContext } = await import(stateUrl);
    const qa = (window as any).__CIRVO_QA__;
    uiContext.connState = "connected";
    qa.seed(5);
    const s = qa.state();
    Object.assign(s.me, { displayName: "Илья", nameGradient: "#edbb91,#ebb3d1" });
    s.members.find((member: any) => member.userId === "qa-user-0").displayName = "Мария";
    s.selectedChannelId = "qa-voice";
    const makeStream = (color: string, label: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 270;
      const context = canvas.getContext("2d")!;
      const stream = canvas.captureStream(12);
      const timer = setInterval(() => {
        context.fillStyle = color;
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = "#fff";
        context.font = "22px sans-serif";
        context.fillText(label, 20, 40);
      }, 70);
      stream.getVideoTracks()[0].addEventListener("ended", () => clearInterval(timer));
      return stream;
    };
    const audio = new AudioContext();
    const screenAudio = audio.createMediaStreamDestination().stream.getAudioTracks()[0];
    const sources = {
      localCamera: makeStream("#6750a4", "Своя камера"), localScreen: makeStream("#285c4d", "Свой экран"),
      peerCamera: makeStream("#294e86", "Камера участника"), peerScreen: makeStream("#874d4d", "Экран участника"),
    };
    s.voiceSnapshot = {
      state: "active", channelId: "qa-voice", selfSessionId: "self", muted: false, cameraOn: true, screenSharing: true,
      participants: [{ userId: "qa-me", sessionId: "self" }, { userId: "qa-user-0", sessionId: "peer", cameraOn: true, screenSharing: true }],
    };
    const stopLocal = async () => { s.voiceSnapshot = { ...s.voiceSnapshot, screenSharing: false }; qa.render(); };
    qa.replaceVoiceManager({
      getSnapshot: () => s.voiceSnapshot,
      getLocalStream: () => sources.localCamera,
      getRemoteStream: () => sources.peerCamera,
      getLocalVideoStream: (slot: string) => slot === "camera" ? sources.localCamera : sources.localScreen,
      getRemoteVideoStream: (_id: string, slot: string) => slot === "camera" ? sources.peerCamera : sources.peerScreen,
      getRemoteAudioTracks: () => ({ voice: null, screen: screenAudio }),
      updateRemoteScreenPlayout: () => {},
      isActive: () => true,
      toggleScreenShare: stopLocal,
    });
    (window as any).__voiceStage = { sources, stopLocal, end: (source: "localScreen" | "peerScreen") => {
      const track = sources[source].getVideoTracks()[0];
      track.stop();
      track.dispatchEvent(new Event("ended"));
    } };
    qa.render();
  });
});

test("choosing shares keeps the speaker, local broadcast and unrelated PiP alive", async ({ page }, testInfo) => {
  await page.setViewportSize({width:1180,height:760});
  await page.evaluate(async () => {
    const path = "/src/app/state.ts";
    const {uiContext} = await import(path);
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    const snapshot = state.voiceSnapshot;
    const original = uiContext.voiceMgr;
    const source = snapshot.participants[1];
    source.watchingScreen = false;
    snapshot.screenSharing = false;
    const history: unknown[][] = [];
    (window as any).__watched = history;
    Object.defineProperty(document, "pictureInPictureEnabled", {configurable:true,value:false});
    const peerAudio = original.getRemoteAudioTracks("peer").screen;
    const voice = new AudioContext().createMediaStreamDestination().stream.getAudioTracks()[0];
    const second = (window as any).__voiceStage.sources.localScreen.clone();
    // Keep returning populated tracks here even when delivery has been disabled.
    // A delayed network update must not make an unsubscribed stream audible or visible.
    original.getRemoteAudioTracks = (id: string) => id === "peer" ? {voice,screen:peerAudio} : {voice:null,screen:null};
    const getVideo = original.getRemoteVideoStream.bind(original);
    original.getRemoteVideoStream = (id:string, slot:string) => id === "guest" ? slot === "screen" ? second : null : getVideo(id,slot);
    original.setScreenSubscription = (id:string, watch:boolean) => {
      history.push([id,watch]);
      snapshot.participants.find((p:any) => p.sessionId === id).watchingScreen = watch;
      qa.render();
    };
    original.setAllScreenSubscriptions = (watch:boolean) => {
      history.push(["all",watch]);
      for (const p of snapshot.participants.slice(1)) p.watchingScreen = watch;
      qa.render();
    };
    qa.render();
  });
  const peerTile = page.locator(peer);
  const guest = page.locator('[data-voice-stream="guest"]');
  const watchPeer = page.locator('[data-voice-watch="peer"]');
  const all = page.locator('[data-voice-watch-all="yes"]');
  const none = page.locator('[data-voice-watch-all="no"]');
  await expect(page.locator("video[data-voice-screen-video]")).toHaveCount(0);
  await expect(page.locator("audio")).toHaveCount(1);
  await expect(watchPeer).toHaveAccessibleName("Смотреть · Мария");
  await expect(all).toHaveCount(0);
  await watchPeer.click();
  await expect(peerTile).toBeVisible();
  await expect(page.locator("audio")).toHaveCount(2);
  const first = await peerTile.locator("video").elementHandle();
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const snapshot = qa.state().voiceSnapshot;
    snapshot.participants.push({userId:"qa-user-1",sessionId:"guest",screenSharing:true,watchingScreen:false});
    snapshot.screenSharing = true;
    qa.render();
  });
  await expect(page.locator(".voice-primary [data-voice-stream]")).toHaveAttribute("data-voice-stream","peer");
  expect(await peerTile.locator("video").evaluate((el,before) => el === before, first)).toBe(true);
  await expect(page.locator(".voice-watch-count")).toHaveText("1 / 2");
  await expect(guest).toHaveCount(0);
  await peerTile.hover();
  await page.screenshot({path:testInfo.outputPath("watch-one.png")});
  await peerTile.locator("[data-voice-screen-volume]").click();
  await expect(page.locator(".voice-volume-menu [data-volume-kind=screen]")).toBeVisible();
  await expect(page.locator(".voice-volume-menu [data-volume-kind=voice]")).toHaveCount(0);
  await page.locator("[data-voice-volume-close]").click({position:{x:2,y:2}});
  await peerTile.locator(pip).click();
  const floating = page.locator('video[data-floating-voice-screen="peer"]');
  await expect(floating).toBeVisible();
  await all.click();
  await expect(all).toBeDisabled();
  await expect(guest).toBeVisible();
  const heldGuest = await guest.locator("video").elementHandle();
  await guest.locator("[data-voice-unwatch]").click();
  await expect(guest).toHaveCount(0);
  expect(await heldGuest!.evaluate(el => !(el as HTMLVideoElement).srcObject)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(floating).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.setViewportSize({width:800,height:600});
  await none.click();
  await expect(none).toBeDisabled();
  await expect(floating).toHaveCount(0);
  await expect(peerTile).toHaveCount(0);
  await expect(page.locator("audio")).toHaveCount(1);
  await expect(page.locator(local)).toBeVisible();
  await expect(page.locator('video[data-voice-peer="peer"]')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
  await page.locator(".voice-watch-count").click();
  const list = page.locator("#voice-presenters");
  await expect(list).toBeVisible();
  await expect(list.locator("button")).toHaveCount(2);
  await page.screenshot({path:testInfo.outputPath("watch-list.png")});
  await list.locator('[data-voice-watch-row="peer"]').click();
  await expect(list).toBeHidden();
  await expect(peerTile).toBeVisible();
  await expect(page.locator("audio")).toHaveCount(2);
  expect(await page.evaluate(() => (window as any).__watched)).toEqual([
    ["peer",true],["all",true],["guest",false],["all",false],["peer",true],
  ]);
});

test("the automatic viewing preference follows Voice & video without restarting local capture", async ({page}) => {
  await page.evaluate(async () => {
    const path = "/src/app/state.ts";
    const {uiContext} = await import(path);
    const qa = (window as any).__CIRVO_QA__;
    const source = qa.state().voiceSnapshot.participants[1];
    source.watchingScreen = false;
    uiContext.voiceMgr.setAllScreenSubscriptions = (watch:boolean) => {
      source.watchingScreen = watch;
      qa.render();
    };
    Object.defineProperty(document, "pictureInPictureEnabled", {configurable:true,value:false});
    qa.render();
  });
  const settings = async () => {
    await page.locator("#open-profile").click();
    await page.locator('[data-settings-tab="voice"]').click();
    await page.locator('[data-vs-tab="share"]').click();
  };
  const automatic = page.locator("#vs-auto-watch");
  const stored = () => page.evaluate(async () => {
    const path = "/src/call/voiceSettings.ts";
    return (await import(path)).getVoiceSettings().autoWatchScreens;
  });
  const remote = page.locator(peer);
  await expect(remote).toHaveCount(0);
  await settings();
  await expect(automatic).not.toBeChecked();
  await automatic.check();
  expect(await stored()).toBe(true);
  await page.locator(".settings-close").click();
  await expect(remote).toBeVisible();
  await remote.locator(pip).click();
  const floating = page.locator('video[data-floating-voice-screen="peer"]');
  await expect(floating).toBeVisible();
  await settings();
  await expect(automatic).toBeChecked();
  await automatic.uncheck();
  expect(await stored()).toBe(false);
  await page.locator(".settings-close").click();
  await expect(floating).toHaveCount(0);
  await expect(remote).toHaveCount(0);
  await expect(page.locator('[data-voice-watch="peer"]')).toBeVisible();
  expect(await page.locator(local).locator("video").evaluate(v =>
    (v as HTMLVideoElement).srcObject === (window as any).__voiceStage.sources.localScreen)).toBe(true);
});

test("the camera and share keep separate videos, and selection, pin and fullscreen survive repaint", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const self = page.locator(local);
  const remote = page.locator(peer);
  await expect(page.locator(".voice-stream-grid [data-voice-stream]")).toHaveCount(2);
  await expect(page.locator(".voice-strip-tiles [data-voice-tile]")).toHaveCount(2);
  const tracksCorrect = await page.evaluate(() => {
    const { sources } = (window as any).__voiceStage;
    const streamFor = (selector: string) => document.querySelector<HTMLVideoElement>(selector)?.srcObject;
    return streamFor('video[data-voice-self]') === sources.localCamera &&
      streamFor('video[data-voice-peer="peer"]') === sources.peerCamera &&
      streamFor('video[data-voice-screen-video="self"]') === sources.localScreen &&
      streamFor('video[data-voice-screen-video="peer"]') === sources.peerScreen;
  });
  expect(tracksCorrect).toBe(true);
  await expect.poll(() => page.locator(".voice-room video").evaluateAll(videos =>
    videos.every(video => (video as HTMLVideoElement).readyState >= 2),
  )).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("voice-camera-and-two-shares.png") });
  const camera = await page.locator('video[data-voice-peer="peer"]').elementHandle();
  const stream = await remote.locator("video").elementHandle();

  await remote.getByRole("button", { name: /Показать стрим крупно/ }).click();
  await expect(page.locator(`.voice-primary ${peer}`)).toBeVisible();
  await expect(page.locator(`.voice-strip-tiles ${local}`)).toBeVisible();
  await expect(page.locator(".voice-strip-tiles [data-voice-tile]")).toHaveCount(2);
  await remote.hover();
  await expect(remote.locator(".voice-tile-tools")).toHaveCSS("opacity", "1");
  await page.screenshot({ path: testInfo.outputPath("voice-focused-share.png") });
  expect(await remote.locator("video").evaluate((video, held) => video === held, stream)).toBe(true);
  expect(await page.locator('video[data-voice-peer="peer"]').evaluate((video, held) => video === held, camera)).toBe(true);
  await remote.getByRole("button", { name: "Закрепить эту демонстрацию крупно для себя" }).click();
  await expect(remote.getByRole("button", { name: "Открепить демонстрацию и вернуть общую раскладку" })).toHaveAttribute("aria-pressed", "true");
  await expect(remote.getByRole("button", { name: "Открепить демонстрацию и вернуть общую раскладку" })).toHaveAttribute("data-tooltip", /общую раскладку/);
  await remote.locator(fullscreen).click();
  const view = page.locator(fullscreenView);
  await expect(view).toHaveAttribute("data-voice-fullscreen", "screen:peer");
  await expect.poll(() => view.locator("video").evaluate(video => (video as HTMLVideoElement).readyState)).toBeGreaterThan(1);
  const video = await view.locator("video").elementHandle();
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  expect(await view.locator("video").evaluate((shown, previous) => shown === previous, video)).toBe(true);
  expect(await remote.locator("video").evaluate((shown, previous) => shown === previous, stream)).toBe(true);
  await view.locator(fullscreenExit).click();
  await expect(view).toHaveCount(0);
  await remote.getByRole("button", { name: "Открепить демонстрацию и вернуть общую раскладку" }).click();
  await expect(page.locator(".voice-stream-grid [data-voice-stream]")).toHaveCount(2);
  await expect(self).toBeVisible();
});

test("the CSS fullscreen fallback covers the app and wakes its only control on input", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    Element.prototype.requestFullscreen = () => Promise.reject(new Error("Native fullscreen unavailable"));
    // The browser test has no Tauri frame. Put its equivalent above ordinary app layers.
    const chrome = document.createElement("header");
    chrome.className = "window-frame";
    chrome.style.cssText = "position:fixed;inset:0 0 auto;height:38px;z-index:2147483647;background:red";
    chrome.textContent = "Cirvo";
    document.body.prepend(chrome);
  });
  const trigger = page.locator(peer).locator(fullscreen);
  await trigger.click();
  const view = page.locator(fullscreenView);
  const exit = view.locator(fullscreenExit);
  const shade = () => view.locator(".voice-fullscreen-panel").evaluate(panel => {
    const style = getComputedStyle(panel, "::after");
    return { opacity: Number(style.opacity), transition: Number.parseFloat(style.transitionDuration) };
  });
  await expect(view).toBeVisible();
  const people = view.getByRole("button", {name: "Список участников"});
  await people.click();
  await expect(view.getByRole("listitem")).toHaveCount(2);
  await view.getByRole("button", {name: "Скрыть участников"}).hover();
  await page.screenshot({ path: testInfo.outputPath("fullscreen-people.png") });
  await view.getByRole("button", {name: "Скрыть участников"}).click();
  const cover = await view.evaluate(dialog => {
    const bounds = dialog.getBoundingClientRect();
    const covers = [[1, 1], [innerWidth - 2, 1], [1, innerHeight - 2], [innerWidth - 2, innerHeight - 2]]
      .every(([x, y]) => dialog.contains(document.elementFromPoint(x, y)));
    const button = dialog.querySelector("[data-voice-fs-exit]")!.getBoundingClientRect();
    return {
      bounds: [bounds.x, bounds.y, bounds.width, bounds.height],
      clear: getComputedStyle(dialog).backgroundColor === "rgb(0, 0, 0)",
      covers,
      exitOffset: [innerWidth - button.right, innerHeight - button.bottom],
      native: document.fullscreenElement !== null,
    };
  });
  expect(cover).toEqual({ bounds: [0, 0, 800, 600], clear: true, covers: true, exitOffset: [16, 16], native: false });
  await expect.poll(() => view.locator("video").evaluate(video => (video as HTMLVideoElement).readyState)).toBeGreaterThan(1);
  await expect.poll(shade).toEqual({ opacity: 0.28, transition: 0.16 });
  await expect(exit).toBeHidden({ timeout: 4200 });
  await expect(view.locator("video")).toHaveCSS("cursor", "none");
  await expect.poll(shade).toEqual({ opacity: 0, transition: 0.16 });
  await page.screenshot({ path: testInfo.outputPath("fullscreen-css-idle.png") });
  await page.mouse.move(400, 300);
  await expect(exit).toBeVisible();
  await expect(view.locator("video")).not.toHaveCSS("cursor", "none");
  await expect(exit).toBeHidden({ timeout: 4200 });
  await page.keyboard.press("Tab");
  await expect(exit).toBeFocused();
  await expect(exit).toBeVisible();
  await expect(exit).toHaveCSS("outline-style", "solid");
  await expect(exit).toBeHidden({ timeout: 4200 });
  await view.locator("video").dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true, bubbles: true });
  await expect(exit).toBeVisible();
  await expect.poll(shade).toEqual({ opacity: 0.28, transition: 0.16 });
  await page.screenshot({ path: testInfo.outputPath("fullscreen-css-control.png") });
  await page.evaluate(() => document.documentElement.setAttribute("data-reduce-motion", ""));
  expect((await shade()).transition).toBeLessThan(0.001);
  await page.evaluate(() => document.documentElement.removeAttribute("data-reduce-motion"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(shade).toEqual({ opacity: 0.28, transition: 0 });
  await page.keyboard.press("Escape");
  await expect(view).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("the native Fullscreen API exits cleanly and navigation restores the app", async ({ page }, testInfo) => {
  const trigger = page.locator(peer).locator(fullscreen);
  const view = page.locator(fullscreenView);
  const nativeActive = () => page.evaluate(() => document.fullscreenElement?.classList.contains("voice-fullscreen-panel") ?? false);
  await trigger.click();
  await expect.poll(nativeActive).toBe(true);
  await expect(view.locator("video")).toHaveCSS("object-fit", "contain");
  await expect(view.locator(fullscreenExit)).toBeHidden({ timeout: 4200 });
  await page.screenshot({ path: testInfo.outputPath("fullscreen-native-idle.png") });
  await page.evaluate(() => document.exitFullscreen());
  await expect(view).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect.poll(nativeActive).toBe(true);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().selectedChannelId = "qa-chat";
    qa.render();
  });
  await expect(view).toHaveCount(0);
  await expect.poll(nativeActive).toBe(false);
  await expect(page.locator('[data-ch="qa-chat"]')).toBeVisible();
  await page.locator('[data-ch="qa-voice"]').click();
  await expect(trigger).toBeVisible();
});

test("local stop and local or remote track endings close the viewing modes", async ({ page }) => {
  await page.evaluate(() => {
    let active: HTMLVideoElement | null = null;
    Object.defineProperty(document, "pictureInPictureEnabled", { configurable: true, value: true });
    Object.defineProperty(document, "pictureInPictureElement", { configurable: true, get: () => active });
    HTMLVideoElement.prototype.requestPictureInPicture = async function () {
      active = this;
      return {} as PictureInPictureWindow;
    };
    document.exitPictureInPicture = async () => {
      const previous = active;
      active = null;
      previous?.dispatchEvent(new Event("leavepictureinpicture"));
    };
  });
  const self = page.locator(local);
  const remote = page.locator(peer);
  await remote.locator(pip).click();
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.getAttribute("data-pip-source"))).toBe("peer");
  await page.locator('[data-ch="qa-chat"]').click();
  await expect.poll(() => page.evaluate(() => !!document.pictureInPictureElement)).toBe(true);
  await page.locator('[data-ch="qa-voice"]').click();
  await expect.poll(() => page.evaluate(() => document.pictureInPictureElement?.getAttribute("data-pip-source"))).toBe("peer");
  await remote.locator(fullscreen).click();
  await expect(page.locator(fullscreenView)).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!document.pictureInPictureElement)).toBe(false);
  await page.evaluate(() => (window as any).__voiceStage.end("peerScreen"));
  await expect(remote).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => !!document.pictureInPictureElement)).toBe(false);
  await expect(page.locator(fullscreenView)).toHaveCount(0);
  await expect(page.locator('[data-voice-tile="peer"] video')).toBeVisible();

  await self.locator(fullscreen).click();
  await page.evaluate(() => (window as any).__voiceStage.stopLocal());
  await expect(self).toHaveCount(0);
  await expect(page.locator(fullscreenView)).toHaveCount(0);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().voiceSnapshot.screenSharing = true;
    qa.render();
  });
  await self.locator(fullscreen).click();
  await page.evaluate(() => (window as any).__voiceStage.end("localScreen"));
  await expect(self).toHaveCount(0);
  await expect(page.locator(fullscreenView)).toHaveCount(0);
  await expect(page.locator('[data-voice-tile="self"] video')).toBeVisible();
});

test("blur stops rendering the sender's stage preview without interrupting either stream", async ({ page }) => {
  const self = page.locator(local);
  const ownVideo = self.locator("video");
  await expect.poll(() => ownVideo.evaluate((v: HTMLVideoElement) => v.readyState >= 2)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(self.getByText("Демонстрация продолжается")).toBeVisible();
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  await expect(self.getByText("Предпросмотр на паузе")).toBeVisible();
  expect(await ownVideo.evaluate((v: HTMLVideoElement) => [v.paused, v.srcObject === null])).toEqual([true, true]);
  expect(await page.locator(peer).locator("video").evaluate((v: HTMLVideoElement) => !!v.srcObject && !v.paused)).toBe(true);
  expect(await page.evaluate(() => {
    const track = (window as any).__voiceStage.sources.localScreen.getVideoTracks()[0];
    return [track.enabled, track.readyState];
  })).toEqual([true, "live"]);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => ownVideo.evaluate((v: HTMLVideoElement) =>
    v.srcObject === (window as any).__voiceStage.sources.localScreen && !v.paused)).toBe(true);
});

test("PiP falls back inside the app, and blur pauses only the chat preview", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.evaluate(() => {
    Object.defineProperty(document, "pictureInPictureEnabled", { configurable: true, value: true });
    HTMLVideoElement.prototype.requestPictureInPicture = () => Promise.reject(new Error("Unsupported by fixture"));
  });
  await page.locator(peer).locator(pip).click();
  await expect(page.locator('video[data-floating-voice-screen="peer"]')).toBeVisible();
  await expect(page.locator(peer).getByRole("status")).toHaveText("Демонстрация открыта в отдельном окне");
  expect(await page.locator(peer).locator("video").evaluate(v => (v as HTMLVideoElement).srcObject)).toBeNull();
  await page.locator('[data-ch="qa-chat"]').click();
  await expect(page.locator('video[data-floating-voice-screen="peer"]')).toBeVisible();
  await page.locator("[data-close-voice-pip]").click();
  await expect(page.locator("video[data-floating-voice-screen]")).toHaveCount(0);
  const preview = page.locator('video[data-floating-voice-self="screen"]');
  await expect(preview).toBeVisible();
  await expect(page.getByText("Обсудим детали в чате.")).toBeVisible();
  await expect.poll(() => preview.evaluate((video: HTMLVideoElement) => video.readyState >= 2)).toBe(true);
  await page.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
    window.dispatchEvent(new Event("blur"));
  });
  await expect(page.getByText("Предпросмотр на паузе")).toBeVisible();
  expect(await preview.evaluate((video: HTMLVideoElement) => {
    const track = (window as any).__voiceStage.sources.localScreen.getVideoTracks()[0];
    return { paused: video.paused, detached: !video.srcObject, enabled: track.enabled, ready: track.readyState };
  })).toEqual({ paused: true, detached: true, enabled: true, ready: "live" });
  await page.screenshot({ path: testInfo.outputPath("voice-chat-preview-paused.png") });
  await page.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByText("Предпросмотр на паузе")).toBeHidden();
  await expect.poll(() => preview.evaluate((video: HTMLVideoElement) => video.paused)).toBe(false);
  await page.getByRole("button", { name: "Вернуться в голосовой канал" }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.locator(".voice-stream-grid [data-voice-stream]")).toHaveCount(2);
});

test("another browser tab publishes independent camera and screen tracks over WebRTC", async ({ page }) => {
  const sender = await page.context().newPage();
  const offer = await sender.evaluate(async () => {
    const pc = new RTCPeerConnection({ iceServers: [] });
    (window as any).__stagePeer = pc;
    for (const [width, height, color] of [[320, 180, "#294e86"], [640, 360, "#874d4d"]] as const) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d")!;
      const stream = canvas.captureStream(12);
      setInterval(() => {
        context.fillStyle = color;
        context.fillRect(0, 0, width, height);
      }, 70);
      pc.addTrack(stream.getVideoTracks()[0], stream);
    }
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise<void>(resolve => {
      if (pc.iceGatheringState === "complete") resolve();
      pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") resolve(); });
    });
    return pc.localDescription!.toJSON();
  });
  const answer = await page.evaluate(async (offer) => {
    const pc = new RTCPeerConnection({ iceServers: [] });
    (window as any).__stagePeer = pc;
    const { sources } = (window as any).__voiceStage;
    pc.ontrack = ({ streams, transceiver }) => {
      if (transceiver.mid === "0") sources.peerCamera = streams[0];
      if (transceiver.mid === "1") sources.peerScreen = streams[0];
      (window as any).__CIRVO_QA__.render();
    };
    await pc.setRemoteDescription(offer);
    await pc.setLocalDescription(await pc.createAnswer());
    await new Promise<void>(resolve => {
      if (pc.iceGatheringState === "complete") resolve();
      pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") resolve(); });
    });
    return pc.localDescription!.toJSON();
  }, offer);
  await sender.evaluate(answer => (window as any).__stagePeer.setRemoteDescription(answer), answer);
  const sizes = () => page.evaluate(() => [
    document.querySelector<HTMLVideoElement>('video[data-voice-peer="peer"]')?.videoWidth,
    document.querySelector<HTMLVideoElement>('video[data-voice-screen-video="peer"]')?.videoWidth,
  ]);
  await expect.poll(sizes, { timeout: 12_000 }).toEqual([320, 640]);
  await page.locator(peer).getByRole("button", { name: /Показать стрим крупно/ }).click();
  await expect.poll(sizes).toEqual([320, 640]);
  await sender.close();
});

test("participant tiles and sidebar show effective audio states including deafen", async ({page}) => {
  const tile = page.locator('[data-voice-tile="peer"]');
  const update = (patch: Record<string, boolean>) => page.evaluate(values => {
    const qa = (window as any).__CIRVO_QA__;
    Object.assign(qa.state().voiceSnapshot.participants.find((p: any) => p.sessionId === "peer"), values);
    qa.render();
  }, patch);
  await update({selfMuted: true});
  const row = page.locator('[data-voice-inline-session="peer"]');
  await expect(row.getByRole("img", {name: "Микрофон выключен", exact: true})).toBeVisible();
  await expect(tile.getByRole("img", {name: "Микрофон выключен", exact: true})).toBeVisible();
  await update({selfMuted: false, selfDeafened: true});
  await expect(row.getByRole("img", {name: "Звук выключен", exact: true})).toBeVisible();
  await expect(tile.getByRole("img", {name: "Звук выключен", exact: true})).toBeVisible();
  await expect(tile.getByRole("img", {name: "Микрофон выключен", exact: true})).toBeVisible();
  await expect(row.getByRole("img", {name: "Микрофон выключен", exact: true})).toBeVisible();
  await update({selfDeafened: false, serverMuted: true});
  await expect(tile.getByRole("img", {name: "Микрофон выключен на сервере", exact: true})).toBeVisible();
  await expect(row.locator(".voice-tile-audio-status")).toHaveCount(1);
  await update({serverMuted: false, serverDeafened: true});
  for (const target of [row, tile]) {
    await expect(target.getByRole("img", {name: "Микрофон выключен на сервере", exact: true})).toBeVisible();
    await expect(target.getByRole("img", {name: "Звук выключен на сервере", exact: true})).toBeVisible();
  }
});
