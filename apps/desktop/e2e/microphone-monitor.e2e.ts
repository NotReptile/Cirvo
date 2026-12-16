import { expect, test } from "@playwright/test";

test("local microphone playback isolates both transports and follows the live input gain", async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [], actions: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    const { uiContext: ui } = await import("/src/app/state.ts");
    const { remoteAudioRouter } = await import("/src/call/remoteAudio.ts");
    const { toggleDeafen, manualToggleMute, pttDown } = await import("/src/app/ui/loaders.ts");
    const audio = new AudioContext();
    const tone = audio.createOscillator();
    const dest = audio.createMediaStreamDestination();
    tone.connect(dest);
    tone.start();
    const input = dest.stream;
    const managers = [ui.voiceMgr, ui.callMgr];
    const tracks = managers.map(manager => {
      const mic = input.getAudioTracks()[0].clone();
      const screen = mic.clone();
      manager.localStream = new MediaStream([mic, screen]);
      manager.share.audio = screen;
      return [mic, screen];
    });
    ui.callMgr.setMute(true);
    const enabled = () => tracks.flat().map(track => track.enabled);
    let beforeCapture: boolean[] = [];
    navigator.mediaDevices.getUserMedia = async () => {
      beforeCapture = enabled();
      return input;
    };
    // Measure what would reach the chosen headphones, without playing a tone.
    let meter: AnalyserNode | undefined;
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function(this: AudioNode, ...args: any[]) {
      if (args[0] === this.context.destination && this instanceof GainNode) {
        meter = this.context.createAnalyser();
        return connect.call(this, meter);
      }
      return Reflect.apply(connect, this, args);
    } as typeof connect;
    (window as any).monitor = {
      state: () => ({ beforeCapture, enabled: enabled(), deaf: remoteAudioRouter.deafened,
        input: input.getAudioTracks()[0].readyState, ctx: meter?.context.state }),
      shortcuts: () => { toggleDeafen(); manualToggleMute(); pttDown(); },
      peak: () => {
        if (!meter) return -1;
        const samples = new Float32Array(meter.fftSize);
        meter.getFloatTimeDomainData(samples);
        return Math.max(...samples);
      },
    };
    const s = qa.state();
    s.modal = "settings";
    s.settings.tab = "voice";
    qa.render();
  });
  const state = () => page.evaluate(() => (window as any).monitor.state());
  const peak = () => page.evaluate(() => (window as any).monitor.peak());
  const testButton = page.locator("#vs-test-mic");
  await expect(page.locator('input[name="vs-denoiser"][value="cirvo"]')).toBeChecked();
  await expect(page.locator("#vs-test-hint")).toHaveCount(0);
  await testButton.click();
  // Focus suppresses the oscillator's steady tone. Confirm it runs, then
  // measure gain against the original signal at zero suppression.
  await expect.poll(peak).toBeGreaterThan(0.0001);
  await expect.poll(peak).toBeLessThan(0.5);
  await page.locator("#vs-denoiser-intensity").fill("0");
  await expect.poll(peak).toBeGreaterThan(0.7);
  await expect(page.locator("#vs-test-hint")).toHaveCount(0);
  await page.evaluate(() => (window as any).monitor.shortcuts());
  const silent = [false, false, false, false];
  expect(await state()).toMatchObject({ beforeCapture: silent, enabled: silent, deaf: true, input: "live" });
  await page.locator("#vs-mic-gain").fill("0");
  await expect.poll(peak).toBeLessThan(0.01);
  await page.locator("#vs-mic-gain").fill("100");
  await expect.poll(peak).toBeGreaterThan(0.7);
  await page.keyboard.press("Escape");
  await expect(testButton).toHaveCount(0);
  await expect.poll(state).toMatchObject({ enabled: [true, true, false, true], deaf: false, input: "ended", ctx: "closed" });
});
