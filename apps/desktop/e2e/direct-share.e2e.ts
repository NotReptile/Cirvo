import { expect, test } from "@playwright/test";

for (const mode of ["direct", "mesh"]) {
  test(`${mode} peers send the selected share, resize it live and restart without losing voice`, async ({ page }) => {
    await page.routeWebSocket("**/ws*", () => {});
    await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
    await page.goto("/");
    await page.waitForFunction(() => "__CIRVO_QA__" in window);
    const qhd = process.env.CIRVO_TEST_QHD === "1";
    const codec = process.env.CIRVO_TEST_CODEC ?? "auto";
    const highSize = qhd ? [2560, 1440] : [1920, 1080];
    await page.evaluate(async ({ mode, highSize }) => {
      const url = "/src/call/callManager.ts";
      const { CallManager } = await import(url);
      const channelUrl = "/src/call/voiceChannelManager.ts";
      const { VoiceChannelManager } = await import(channelUrl);
      const mesh = mode === "mesh";
      const Manager = mesh ? VoiceChannelManager : CallManager;
      const member = (id: string) => ({ sessionId: id, userId: id, username: id, joinedAt: new Date().toISOString() });
      const listeners = new Map<string, (e: unknown) => void>();
      const http = { get: async () => ({ iceServers: [] }), post: async () => ({ id: "local", startedAt: new Date().toISOString() }) };
      const client = (id: string, peer: string) => new Manager(mesh ? {
        get: async () => ({ iceServers: [], items: [member("a"), member("b")] }),
        post: async () => ({ channelId: "room", self: member(id), others: id === "b" ? [] : [member(peer)] }),
      } : http, {
        subscribe(fn: (e: unknown) => void) { listeners.set(id, fn); return () => listeners.delete(id); },
        send(event: string, payload: object) {
          const message = JSON.parse(JSON.stringify({ event, payload: { ...payload, from_session_id: id, from_user_id: id } }));
          queueMicrotask(() => listeners.get(peer)?.(message));
          return true;
        },
      });
      const sender = client("a", "b"), viewer = client("b", "a");
      const requests: number[] = [];
      navigator.mediaDevices.getDisplayMedia = async (options) => {
        const video = options?.video as MediaTrackConstraints;
        const fps = (video.frameRate as ConstrainDoubleRange).max!;
        requests.push(fps);
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = highSize;
        const ctx = canvas.getContext("2d")!;
        const stream = canvas.captureStream(fps);
        const track = stream.getVideoTracks()[0];
        let frame = 0;
        const draw = () => {
          if (track.readyState === "ended") return;
          ctx.fillStyle = "#132947";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = "white";
          ctx.fillRect((frame++ * 14) % canvas.width, 60, 120, 80);
          requestAnimationFrame(draw);
        };
        draw();
        return stream;
      };
      const player = document.createElement("video");
      player.muted = player.autoplay = true;
      document.body.append(player);
      const remote = () => viewer.getRemoteStream("a");
      viewer.subscribe(() => {
        const stream = mesh ? viewer.getRemoteVideoStream("a", "screen") : remote();
        if (stream !== player.srcObject) player.srcObject = stream;
      });
      const stateUrl = "/src/app/state.ts";
      const { SCREEN_SHARE_PRESETS } = await import(stateUrl);
      const high = SCREEN_SHARE_PRESETS[highSize[1] === 1440 ? "1440p60" : "1080p60"];
      const low = SCREEN_SHARE_PRESETS["720p30"];
      (window as any).pair = { sender, viewer, player, high, low, requests, remote };
      if (mesh) {
        await viewer.join("room");
        await sender.join("room");
      } else await sender.placeCall("b");
    }, { mode, highSize });
    const pairState = () => page.evaluate(() => (window as any).pair.viewer.getSnapshot().state);
    if (mode === "direct") {
      await expect.poll(pairState).toBe("incoming");
      await page.evaluate(() => (window as any).pair.viewer.acceptIncoming());
    }
    await expect.poll(pairState).toBe("active");
    await expect.poll(() => page.evaluate(() => (window as any).pair.sender.getSnapshot().state)).toBe("active");
    await expect.poll(() => page.evaluate(() => (window as any).pair.remote()?.getAudioTracks()[0]?.muted)).toBe(false);
    const toggle = () => page.evaluate(codec => {
      const { sender, high } = (window as any).pair;
      return sender.toggleScreenShare(high, { codec, capture: "auto", mode: "auto" });
    }, codec);
    const size = () => page.evaluate(() => {
      const { player } = (window as any).pair;
      return [player.videoWidth, player.videoHeight];
    });
    const watch = async () => {
      if (mode !== "mesh") return;
      // Share announcements don't opt a viewer in. A new broadcast, even
      // from the same participant, needs a fresh choice in manual mode.
      await expect.poll(() => page.evaluate(() => {
        const { viewer } = (window as any).pair;
        const source = viewer.getSnapshot().participants.find((p: {sessionId: string}) => p.sessionId === "a");
        return [source?.screenSharing, source?.watchingScreen, !!viewer.getRemoteVideoStream("a", "screen")];
      })).toEqual([true, false, false]);
      await page.evaluate(() => (window as any).pair.viewer.setScreenSubscription("a", true));
    };
    // Measure frames actually presented to the viewer. Synthetic local media
    // can't guarantee a particular FPS across machines and CI environments.
    const sample = async (label: string) => {
      const result = await page.evaluate(async () => {
        const player: HTMLVideoElement = (window as any).pair.player;
        return new Promise<number[]>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error("Viewer playback stalled")), 5000);
          let start = 0, last = 0, frames = 0, maxGap = 0;
          const tick = (now: number) => {
            if (!start) start = now;
            if (last) {
              frames++;
              maxGap = Math.max(maxGap, now - last);
            }
            last = now;
            if (now - start < 1500) player.requestVideoFrameCallback(tick);
            else {
              clearTimeout(timeout);
              resolve([player.videoWidth, player.videoHeight, Math.round(frames * 1000 / (now - start)), Math.round(maxGap)]);
            }
          };
          player.requestVideoFrameCallback(tick);
        });
      });
      const stats = await page.evaluate(async () => {
        const { viewer } = (window as any).pair;
        return (await viewer.collectVideoStats()).inbound.map((s: any) => [s.codec, s.fps, s.framesDropped, s.freezeCount]);
      });
      console.log(mode, label, codec, "width, height, displayed fps, longest gap ms", result, "codec, received fps, dropped, freezes", stats);
    };
    expect(await toggle()).toBe(true);
    await watch();
    await expect.poll(size, { timeout: 8000 }).toEqual(highSize);
    await sample("initial");
    const history = () => page.evaluate(async () => {
      const { sender } = (window as any).pair;
      const { recent } = await sender.collectVideoStats();
      return recent.map((s: any) => [s.sourceFps, s.fps]);
    });
    await expect.poll(async () => (await history()).some(([input, sent]: number[]) => input > 0 && sent > 0)).toBe(true);
    console.log(mode, "source and send FPS", await history());
    for (const preset of ["low", "high"]) {
      await page.evaluate(key => {
        const pair = (window as any).pair;
        return pair.sender.applyScreenShareQuality(pair[key]);
      }, preset);
      await expect.poll(size).toEqual(preset === "low" ? [1280, 720] : highSize);
      await sample(preset);
    }
    expect(await toggle()).toBe(false);
    expect(await history()).toEqual([]);
    await expect.poll(() => page.evaluate(() => (window as any).pair.remote().getVideoTracks()
      .filter((track: MediaStreamTrack) => track.readyState === "live" && !track.muted).length)).toBe(0);
    expect(await toggle()).toBe(true);
    await watch();
    await expect.poll(() => page.evaluate(async () => {
      const { viewer } = (window as any).pair;
      return (await viewer.collectVideoStats()).inbound.map((video: any) => video.width);
    })).toContain(highSize[0]);
    await sample("restart");
    expect(await page.evaluate(() => {
      const { sender, viewer, requests } = (window as any).pair;
      const audio = (window as any).pair.remote().getAudioTracks()[0];
      const voice = audio.readyState === "live" && !audio.muted;
      sender.dispose();
      viewer.dispose();
      return { voice, requests };
    })).toEqual({ voice: true, requests: [60, 60] });
  });
}
