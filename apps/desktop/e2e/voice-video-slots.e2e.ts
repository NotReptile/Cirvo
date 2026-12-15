import { expect, test } from "@playwright/test";

test.use({ launchOptions: { args: [
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
  "--mute-audio",
] } });

test("mesh publishes both independent videos to a late peer and stops the exact source", async ({ page }) => {
  await page.context().grantPermissions(["microphone"]);
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  const result = await page.evaluate(async () => {
    const path = "/src/call/voiceChannelManager.ts";
    const { VoiceChannelManager } = await import(path);
    const until = async (label: string, check: () => boolean) => {
      const deadline = Date.now() + 8_000;
      while (!check()) {
        if (Date.now() > deadline) throw new Error(`Media state did not converge: ${label}`);
        await new Promise(resolve => setTimeout(resolve, 30));
      }
    };
    const sinks = new Map<string, (event: object) => void>();
    const codecSenders = new Set<string>();
    const setCodecPreferences = RTCRtpTransceiver.prototype.setCodecPreferences;
    if (setCodecPreferences) {
      RTCRtpTransceiver.prototype.setCodecPreferences = function (codecs) {
        if (this.sender.track) codecSenders.add(this.sender.track.id);
        setCodecPreferences.call(this, codecs);
      };
    }
    const roster: { userId: string; sessionId: string; membershipId: string; username: string; joinedAt: string }[] = [];
    const channelId = "room";
    const dispatch = (target: string, event: object) => queueMicrotask(() => sinks.get(target)?.(event));
    const manager = (id: string) => new VoiceChannelManager({
      baseUrl: "",
      get: async (url: string) => url.endsWith("/participants") ? { items: [...roster] } : { iceServers: [] },
      post: async (_url: string, body: { leaseOwner?: string }) => {
        const self = { userId: id, sessionId: id, membershipId: `${id}-membership`, username: id, joinedAt: new Date().toISOString() };
        const others = [...roster];
        roster.push(self);
        // Drop the join notification: the first peer must still discover the late viewer.
        return { channelId, self, others, leaseOwner: body.leaseOwner };
      },
      del: async () => {},
    }, {
      subscribe: (listener: (event: object) => void) => { sinks.set(id, listener); return () => sinks.delete(id); },
      send: (event: string, payload: { target_session_id: string }) => {
        dispatch(payload.target_session_id, { event, channelId, payload: { ...payload, from_session_id: id } });
        return true;
      },
    });
    const audio = new AudioContext();
    const screenAudio = audio.createMediaStreamDestination();
    const video = (color: string) => {
      const canvas = document.createElement("canvas");
      canvas.width = 160;
      canvas.height = 120;
      const context = canvas.getContext("2d")!;
      const draw = () => { context.fillStyle = color; context.fillRect(0, 0, canvas.width, canvas.height); };
      draw();
      const timer = setInterval(draw, 70);
      const track = canvas.captureStream(12).getVideoTracks()[0];
      return { track, active: false, dispose: () => { clearInterval(timer); track.stop(); } };
    };
    const sender = manager("publisher");
    const receiver = manager("viewer");
    const camera1 = video("rgb(0,190,20)");
    const camera2 = video("rgb(0,190,20)");
    const screen = video("rgb(20,40,220)");
    const screenTrack = screenAudio.stream.getAudioTracks()[0];
    navigator.mediaDevices.getDisplayMedia = async () => new MediaStream([screen.track, screenTrack]);
    const observe = async (stream: MediaStream) => {
      const element = document.createElement("video");
      element.muted = true;
      element.srcObject = stream;
      await element.play();
      await until("decoded frame", () => element.videoWidth > 0);
      const context = document.createElement("canvas").getContext("2d")!;
      context.drawImage(element, 0, 0, 1, 1);
      const [, green, blue] = Array.from(context.getImageData(0, 0, 1, 1).data);
      element.srcObject = null;
      return { green, blue };
    };
    try {
      await sender.join(channelId);
      await sender.toggleCamera(camera1);
      await sender.toggleScreenShare({ width: 160, height: 120, frameRate: 12, maxBitrate: 432_000 },
        { mode: "sharp", codec: "vp8", capture: "native" });
      const local = sender.getSnapshot();
      if (!local.cameraOn || !local.screenSharing) throw new Error("Both local videos must stay on");
      await receiver.join(channelId);
      const remote = (slot: "camera" | "screen") => receiver.getRemoteVideoStream("publisher", slot);
      await until("camera and screen invitation", () => !!remote("camera") &&
        receiver.getSnapshot().participants.some((p: any) => p.sessionId === "publisher" && p.screenSharing && p.watchingScreen === false));
      if (remote("screen")) throw new Error("A late viewer must opt in before receiving a screen");
      receiver.setScreenSubscription("publisher", true);
      await until("both remote videos", () => !!remote("camera") && !!remote("screen"));
      const initialCamera = remote("camera")!;
      const initialScreen = remote("screen")!;
      const cameraColor = await observe(initialCamera);
      const screenColor = await observe(initialScreen);
      const peers = (sender as any).peers as Map<string, { pc: RTCPeerConnection }>;
      const videoSender = (track: MediaStreamTrack) => peers.get("viewer")?.pc.getSenders().find(item => item.track === track);
      const cameraCap = videoSender(camera1.track)?.getParameters().encodings?.[0]?.maxBitrate ?? null;
      const screenCap = videoSender(screen.track)?.getParameters().encodings?.[0]?.maxBitrate ?? null;
      const trackCounts = [initialCamera.getTracks().length, initialScreen.getTracks().length];
      await sender.toggleCamera();
      await until("camera stopped", () => remote("camera") === null);
      const sameScreen = remote("screen") === initialScreen;
      await sender.toggleCamera(camera2);
      await until("replacement camera", () => !!remote("camera"));
      const newCamera = remote("camera")!;
      const currentAudio = receiver.getRemoteAudioTracks("publisher");
      screen.track.dispatchEvent(new Event("ended"));
      await until("screen stopped", () => remote("screen") === null);
      return { cameraColor, screenColor, trackCounts, cameraCap, screenCap, sameScreen,
        cameraReplaced: newCamera !== initialCamera && remote("camera") === newCamera,
        codecTargetsScreen: !setCodecPreferences || codecSenders.has(screen.track.id) && !codecSenders.has(camera1.track.id),
        noBrowserAudioLoopback: !!currentAudio.voice && !currentAudio.screen,
        micPreserved: !!receiver.getRemoteAudioTracks("publisher").voice,
        audioDetails: { localIds: sender.getLocalStream()?.getAudioTracks().map(t => t.id),
          remoteIds: receiver.getRemoteStream("publisher")?.getAudioTracks().map(t => t.id),
          stateId: receiver.getSnapshot().participants.find((p: any) => p.sessionId === "publisher")?.microphoneTrackId } };
    } finally {
      await Promise.all([sender.leave(), receiver.leave()]);
      camera1.dispose(); camera2.dispose(); screen.dispose();
      for (const track of screenAudio.stream.getTracks()) track.stop();
      await audio.close();
    }
  });
  expect(result.cameraColor.green).toBeGreaterThan(result.cameraColor.blue + 75);
  expect(result.screenColor.blue).toBeGreaterThan(result.screenColor.green + 75);
  expect(result.trackCounts).toEqual([1, 1]);
  expect(result.cameraCap).toBeNull();
  expect(result.screenCap).toBe(432_000);
  expect(result, JSON.stringify(result.audioDetails)).toMatchObject({ sameScreen: true, cameraReplaced: true, codecTargetsScreen: true, noBrowserAudioLoopback: true, micPreserved: true });
});
