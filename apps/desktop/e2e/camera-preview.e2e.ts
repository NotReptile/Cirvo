import { expect, test } from "@playwright/test";

test.beforeEach(async ({page}) => {
  await page.route("**/api/**", route => route.fulfill({ json: {items: [], actions: []} }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(3);
    const state = qa.state();
    state.selectedChannelId = "qa-voice";
    state.voiceSnapshot = {state:"active",channelId:"qa-voice",selfSessionId:"qa-session",muted:false,
      cameraOn:false,screenSharing:false, participants:[{sessionId:"qa-session",userId:"qa-me",username:"qa_me"}]};
    const testCam = (window as any).testCam = {
      requests: [] as string[], tracks: [] as MediaStreamTrack[], published: 0,
      pipeline: null as any, missing: false, listeners:new Set<() => void>(),
    };
    const names = ["Front", "Desk"];
    Object.defineProperties(navigator.mediaDevices, {
      enumerateDevices: {value:async () => names.map(label => ({kind:"videoinput", deviceId:label, label}))},
      getUserMedia: {value:async ({audio,video}: MediaStreamConstraints) => {
        if (audio !== false || !video || typeof video !== "object") throw Error("Unexpected media request");
        const selected = (video.deviceId as ConstrainDOMStringParameters)?.exact ?? "Front";
        testCam.requests.push(String(selected));
        if (testCam.missing) throw new DOMException("Missing camera", "NotFoundError");
        const canvas = document.createElement("canvas");
        canvas.width = 160; canvas.height = 90;
        const ctx = canvas.getContext("2d")!;
        const stream = canvas.captureStream(12);
        const draw = () => {
          ctx.fillStyle = selected === "Desk" ? "#bd784b" : "#59739e";
          ctx.fillRect(0,0,160,90);
          ctx.fillStyle = "#dadce8";
          for (let x=0;x<160;x+=4) ctx.fillRect(x,0,2,90);
        };
        draw();
        const timer = setInterval(() => stream.getVideoTracks()[0].readyState === "ended" ? clearInterval(timer) : draw(), 80);
        testCam.tracks.push(stream.getVideoTracks()[0]);
        return stream;
      }},
    });
    qa.replaceVoiceManager({getSnapshot:() => state.voiceSnapshot, isActive:() => state.voiceSnapshot.state === "active",
      subscribe:(listener:()=>void) => {testCam.listeners.add(listener);return () => testCam.listeners.delete(listener);},
      getLocalStream:() => null, getRemoteStream:() => null,getLocalVideoStream:() => null,getRemoteVideoStream:() => null,
      getRemoteAudioTracks:() => ({voice:null,screen:null}), toggleCamera:async (pipeline?:any) => {
        if (pipeline) {testCam.pipeline = pipeline;testCam.published++;} else {testCam.pipeline?.dispose();testCam.pipeline = null;}
        state.voiceSnapshot.cameraOn = !!pipeline;
        qa.render();
      }});
    qa.render();
  });
});

test("the bundled blur produces a processed video before it is sent", async ({page}) => {
  await page.locator('.voice-room [data-voice-action="camera"]').click();
  const dialog = page.locator("dialog.camera-preview-dialog");
  await expect(dialog.locator("[data-start]")).toBeEnabled();
  await dialog.locator('[name="effect"]').selectOption("blur-strong");
  await expect(dialog.locator("[data-start]")).toBeEnabled({timeout:20000});
  await dialog.locator("[data-start]").click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => {
    const cam = (window as any).testCam;
    return [cam.pipeline.active,cam.pipeline.track !== cam.tracks.at(-1),cam.pipeline.track.readyState];
  })).toEqual([true,true,"live"]);
});

test("camera preview switches devices privately, releases cancelled tracks and publishes the confirmed track once", async ({page}, testInfo) => {
  const toggle = page.locator('.voice-room [data-voice-action="camera"]');
  await toggle.click();
  const dialog = page.locator("dialog.camera-preview-dialog");
  await expect(dialog.locator("[data-start]")).toBeEnabled();
  await dialog.locator('[name="camera"]').selectOption("Desk");
  await expect(dialog.locator("[data-start]")).toBeEnabled();
  await dialog.screenshot({path:testInfo.outputPath("camera-preview.png")});
  expect(await page.evaluate(() => (window as any).testCam.published)).toBe(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).testCam.tracks.every((track:MediaStreamTrack) => track.readyState === "ended"))).toBe(true);
  await toggle.click();
  await dialog.locator('[name="camera"]').selectOption("Desk");
  await dialog.locator("[data-start]").click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => {
    const fixture = (window as any).testCam;
    return [fixture.published, fixture.pipeline.track === fixture.tracks.at(-1), fixture.requests.at(-1)];
  })).toEqual([1,true,"Desk"]);
  await toggle.click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).testCam.tracks.at(-1).readyState)).toBe("ended");
});

test("an absent camera can be retried and leaving the channel cancels the private preview", async ({page}) => {
  await page.evaluate(() => { (window as any).testCam.missing = true; });
  await page.locator('.voice-room [data-voice-action="camera"]').click();
  const dialog = page.locator("dialog.camera-preview-dialog");
  await expect(dialog.getByRole("status")).toContainText("Подключите камеру");
  await expect(dialog.locator("[data-start]")).toBeDisabled();
  await page.evaluate(() => { (window as any).testCam.missing = false; });
  await dialog.locator("[data-retry]").click();
  await expect(dialog.locator("[data-start]")).toBeEnabled();
  await page.evaluate(() => {
    (window as any).__CIRVO_QA__.state().voiceSnapshot.state = "idle";
    (window as any).testCam.listeners.forEach((f:()=>void) => f());
  });
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => [(window as any).testCam.published,(window as any).testCam.tracks.at(-1).readyState])).toEqual([0,"ended"]);
});
