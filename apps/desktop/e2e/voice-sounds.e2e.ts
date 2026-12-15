import { expect, test } from "@playwright/test";

test("voice channel sounds can be previewed, saved and silenced independently", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("cirvo:locale", "en");
    const sounds: { duration: number; peak: number }[] = [];
    Object.assign(window, { testSounds: sounds });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) {
      if (this.buffer) {
        const samples = this.buffer.getChannelData(0);
        sounds.push({ duration: this.buffer.duration, peak: samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0) });
      }
      return start.apply(this, args);
    };
  });
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  const channel = await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(2);
    return qa.state().channels.find((c: { id: string }) => c.id === "qa-voice");
  });
  const readSounds = () => page.evaluate(() => (window as any).testSounds.splice(0));
  await page.locator('[data-voice-action="mute"]').first().click();
  const [mute] = await readSounds();
  expect(mute.duration).toBeGreaterThan(0.2);
  await page.locator('[data-voice-action="deafen"]').first().click();
  const [deafen] = await readSounds();
  expect(deafen.duration).toBeGreaterThan(mute.duration);

  let patch: unknown;
  await page.route("**/channels/qa-voice", route => {
    patch = route.request().postDataJSON();
    return route.fulfill({ json: { ...channel, ...route.request().postDataJSON() } });
  });
  await page.locator('[data-ch-settings="qa-voice"]').click({ force: true });
  const dialog = page.locator(".channel-settings-modal");
  await dialog.getByRole("combobox", { name: "When someone joins" }).click();
  await page.getByRole("option", { name: "Bell", exact: true }).click();
  const [bell] = await readSounds();
  expect(bell.duration).toBeGreaterThan(0.75);
  // Channel previews use the same softer peak as a local join or leave.
  expect(bell.peak).toBeCloseTo(.24, 2);
  await dialog.getByRole("combobox", { name: "When someone leaves" }).click();
  await page.getByRole("option", { name: "Silent" }).click();
  expect(await readSounds()).toEqual([]);
  await dialog.locator("#cs-overview-save").click();
  await expect.poll(() => patch).toEqual({ voiceJoinSound: "bell", voiceLeaveSound: "off" });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await page.locator('[data-ch-settings="qa-voice"]').click({ force: true });
  await expect(dialog.getByRole("combobox", { name: "When someone joins" })).toContainText("Bell");
  await expect(dialog.getByRole("combobox", { name: "When someone leaves" })).toContainText("Silent");
});
