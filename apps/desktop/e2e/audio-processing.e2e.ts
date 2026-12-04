import { expect, test } from "@playwright/test";

test.use({ screenshot: "off", launchOptions: { args: [
  "--use-fake-ui-for-media-stream",
  "--use-fake-device-for-media-stream",
  "--autoplay-policy=no-user-gesture-required",
  "--mute-audio",
] } });

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
});

test("RNNoise reduces seeded fan and broad-band noise and applies the live dry/wet mix", async ({ page }) => {
  const rms = await page.evaluate(async () => {
    const { media } = (window as any).__CIRVO_QA__;
    const ctx = new AudioContext({ sampleRate: 48_000 });
    const input = ctx.createMediaStreamDestination();
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const samples = buffer.getChannelData(0);
    let seed = 552391;
    for (let i = 0; i < samples.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const time = i / ctx.sampleRate;
      const fan = 0.035 * Math.sin(2 * Math.PI * 120 * time) + 0.014 * Math.sin(2 * Math.PI * 240 * time);
      samples[i] = fan * (1 + 0.13 * Math.sin(2 * Math.PI * 4 * time)) + 0.13 * (2 * seed / 2 ** 32 - 1);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(input);
    const silence = ctx.createGain();
    silence.gain.value = 0;
    silence.connect(ctx.destination);
    const analyzer = (signal: AudioNode) => {
      const node = ctx.createAnalyser();
      signal.connect(node).connect(silence);
      return node;
    };
    const read = async (node: AnalyserNode, warmupMs: number) => {
      await new Promise(resolve => setTimeout(resolve, warmupMs));
      const frame = new Float32Array(node.fftSize);
      let sum = 0;
      const count = 8;
      for (let i = 0; i < count; i++) {
        node.getFloatTimeDomainData(frame);
        sum += frame.reduce((power, x) => power + x * x, 0) / frame.length;
        await new Promise(resolve => setTimeout(resolve, 55));
      }
      return Math.sqrt(sum / count);
    };
    source.start();
    await ctx.resume();
    const dryInput = analyzer(source);
    const inputRms = await read(dryInput, 100);
    media.updateVoiceSettings({ denoiserMode: "cirvo", denoiserIntensity: 0 });
    const normal = await media.wrapMicStream(new MediaStream(input.stream.getTracks().map(t => t.clone())));
    try {
      const out = analyzer(ctx.createMediaStreamSource(normal.stream));
      const dry = await read(out, 1_100);
      media.updateVoiceSettings({ denoiserIntensity: 50 });
      const half = await read(out, 350);
      media.updateVoiceSettings({ denoiserIntensity: 100 });
      const full = await read(out, 350);
      media.updateVoiceSettings({ denoiserMode: "cirvo-aggressive", denoiserIntensity: 0 });
      const aggressive = await media.wrapMicStream(new MediaStream(input.stream.getTracks().map(t => t.clone())));
      try {
        const aggressiveOut = analyzer(ctx.createMediaStreamSource(aggressive.stream));
        const forcedWet = await read(aggressiveOut, 1_500);
        media.updateVoiceSettings({ denoiserMode: "cirvo", denoiserIntensity: 0 });
        const forcedWetAfterPreference = await read(aggressiveOut, 350);
        return { input: inputRms, dry, half, full, forcedWet, forcedWetAfterPreference };
      } finally { aggressive.dispose(); }
    } finally {
      normal.dispose();
      source.stop();
      input.stream.getTracks().forEach(track => track.stop());
      await ctx.close();
    }
  });
  console.log("RNNoise RMS", rms);
  expect(rms.input).toBeGreaterThan(0.06);
  expect(rms.dry / rms.input).toBeGreaterThan(0.92);
  expect(rms.dry / rms.input).toBeLessThan(1.08);
  expect(rms.half / rms.dry).toBeGreaterThan(0.38);
  expect(rms.half / rms.dry).toBeLessThan(0.67);
  for (const wet of [rms.full, rms.forcedWet, rms.forcedWetAfterPreference]) {
    expect(wet).toBeGreaterThan(0.0001);
    expect(wet / rms.dry).toBeLessThan(0.54);
  }
});

test("DM and voice-channel send RNNoise tracks with the selected native constraints", async ({ page }) => {
  await page.context().grantPermissions(["microphone"]);
  const cases = await page.evaluate(async () => {
    const callPath = "/src/call/callManager.ts", voicePath = "/src/call/voiceChannelManager.ts";
    const { CallManager } = await import(callPath);
    const { VoiceChannelManager } = await import(voicePath);
    const { media } = (window as any).__CIRVO_QA__;
    const devices = navigator.mediaDevices;
    const getUserMedia = devices.getUserMedia.bind(devices);
    const captured: { requested?: boolean, applied?: boolean, track: MediaStreamTrack }[] = [];
    const sent: RTCRtpSender[] = [];
    const addTrack = RTCPeerConnection.prototype.addTrack;
    RTCPeerConnection.prototype.addTrack = function (track, ...streams) {
      const sender = addTrack.call(this, track, ...streams);
      sent.push(sender);
      return sender;
    };
    devices.getUserMedia = async constraints => {
      const stream = await getUserMedia(constraints);
      const track = stream.getAudioTracks()[0];
      captured.push({ requested: (constraints?.audio as MediaTrackConstraints).noiseSuppression as boolean,
        applied: track.getSettings().noiseSuppression, track });
      return stream;
    };
    const http = {
      get: async () => ({ iceServers: [] }),
      post: async (path: string) => path.endsWith("/join") ? {
        channelId: "voice", self: { userId: "self", sessionId: "self-session", membershipId: "membership" },
        others: [{ userId: "peer", sessionId: "peer-session" }],
      } : { id: "dm", startedAt: new Date().toISOString() },
      del: async () => {},
    };
    const realtime = { subscribe: () => () => {}, send: () => {} };
    const result = [];
    for (const mode of ["cirvo", "cirvo-aggressive"]) {
      media.updateVoiceSettings({ denoiserMode: mode });
      const dm = new CallManager(http, realtime);
      const voice = new VoiceChannelManager(http, realtime);
      try {
        await dm.placeCall("peer");
        await voice.join("voice");
        for (const manager of [dm, voice]) {
          const capture = captured.shift()!;
          const output = manager.getLocalStream().getAudioTracks()[0];
          result.push({ mode, requested: capture.requested, applied: capture.applied,
            processed: output.id !== capture.track.id, sent: sent.shift()?.track === output });
        }
      } finally {
        dm.dispose();
        await voice.leave();
        voice.dispose();
      }
    }
    return result;
  });
  expect(cases).toEqual([
    { mode: "cirvo", requested: false, applied: false, processed: true, sent: true },
    { mode: "cirvo", requested: false, applied: false, processed: true, sent: true },
    { mode: "cirvo-aggressive", requested: true, applied: true, processed: true, sent: true },
    { mode: "cirvo-aggressive", requested: true, applied: true, processed: true, sent: true },
  ]);
});
