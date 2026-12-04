import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(10));
});

test("profile presets, effects and a saved app palette work at narrow and wide sizes", async ({ page }) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().modal = "settings"; qa.state().settings.tab = "profile"; qa.render();
  });
  await page.locator('[data-style-preset="north"]').click();
  await expect(page.locator('input[name="ps-decoration"][value="frost"]')).toBeChecked();
  await expect(page.locator(".settings-profile-head .profile-effect-aurora")).toHaveCount(1);
  await page.locator('label:has(input[name="ps-effect"][value="rain"])').click();
  await expect(page.locator(".settings-profile-head .profile-effect-rain")).toHaveCount(1);
  for (const width of [800, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.locator(".settings-content-body").evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  }
  await page.locator('[data-settings-tab="appearance"]').click();
  await page.locator(".theme-forest").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "forest");
  await page.locator("#ap-motion").check();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "forest");
  await expect(page.locator("html")).toHaveAttribute("data-reduce-motion", "");
});

test("Prism keeps send at the right edge and restores a local background", async ({ page }) => {
  const form = page.locator("#send-form");
  const input = form.locator("[name=body]");
  for (const width of [800, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const send = form.locator("button[type=submit]");
    await input.fill("Проверка отправки " + width);
    await input.focus();
    expect(await input.evaluate(el => getComputedStyle(el).outlineStyle)).toBe("none");
    const a = (await form.boundingBox())!, b = (await send.boundingBox())!;
    expect(a.x + a.width - b.x - b.width).toBeLessThan(12);
    const request = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith("/channels/qa-chat/messages"));
    if (width === 800) await input.press("Enter");
    else await send.click();
    expect((await request).postDataJSON().body).toContain(String(width));
  }
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().modal = "settings"; qa.state().settings.tab = "appearance"; qa.render();
  });
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/rLkAAAAASUVORK5CYII=", "base64");
  await page.locator(".theme-prism").click();
  await page.locator("#ap-opacity").fill("25");
  await page.locator("#ap-blur").fill("0");
  await page.locator("#ap-wallpaper").setInputFiles({ name: "background.png", mimeType: "image/png", buffer: pixel });
  await expect(page.locator("#wallpaper-status")).toHaveText("background.png");
  await expect(page.locator("#wallpaper-preview-frame")).toBeVisible();
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  await expect(page.locator("#wallpaper-preview-frame")).toHaveJSProperty("width", 1);
  await expect(page.locator("#cirvo-wallpaper img")).toBeVisible();
  await expect(page.locator(".wallpaper-preview-pane")).toHaveCSS("background-color", "rgba(24, 27, 44, 0.25)");
  await expect(page.locator(".wallpaper-preview-pane")).toHaveCSS("backdrop-filter", "blur(0px)");
  await page.locator(".settings-content-header h2").click();
  await expect(page.locator(".settings-modal")).toBeVisible();
  await page.locator(".settings-close svg").click();
  await expect(page.locator(".settings-modal")).toHaveCount(0);
  await page.locator('[data-ch="qa-voice"]').click();
  await expect(page.locator(".voice-hero")).toHaveCSS("background-image", "none");
  await expect(page.locator(".content:has(.voice-hero)")).toHaveCSS("background-color", "rgba(24, 27, 44, 0.25)");
  await page.reload();
  await expect(page.locator("#cirvo-wallpaper img")).toHaveCount(1);
});

test("notification inbox marks visible rows on screen, keeps unseen rows unread and stays open", async ({ page }) => {
  const reads = new Set<string>();
  await page.route("**/notifications/*/read", r => { reads.add(new URL(r.request().url()).pathname.split("/").at(-2)!); return r.fulfill({ status: 204 }); });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, s = qa.state();
    s.notifications = Array.from({ length: 28 }, (_, i) => ({ id: "n"+i, kind: "mention", createdAt: new Date().toISOString(), payload: { actorId: "qa-user-1", snippet: "Вопрос "+i } }));
    s.notificationsUnread = 28;
    s.modal = "notifications"; qa.render();
  });
  await expect.poll(() => reads.has("n0")).toBe(true);
  expect(reads.has("n27")).toBe(false);
  await page.locator('[data-notif-id="n0"] .notif-title').click();
  await expect(page.locator(".notif-list")).toBeVisible();
  await page.locator('[data-notif-id="n27"]').scrollIntoViewIfNeeded();
  await expect.poll(() => reads.has("n27")).toBe(true);
});

test("channel player uses shared commands and retains the local search during state refresh", async ({ page }) => {
  await page.route("**/api/v1/music/config", r => r.fulfill({ json: { enabled: true } }));
  const track = { id: "fixture", title: "Тестовая запись", source: "local" };
  let paused = false, seek = 0, queued = false;
  await page.route("**/channels/qa-voice/music*", async r => {
    const req = r.request(), query = new URL(req.url()).searchParams;
    if (req.method() === "GET") return r.fulfill({ json: { items: query.has("query") ? [track] : [], queue: queued ? [track] : [], playing: { ...track, state: paused ? "paused" : "playing", positionMs: seek } } });
    if (req.method() === "PUT") queued = true;
    if (req.method() === "PATCH") {
      const body = req.postDataJSON();
      if (body.action === "pause") paused = true;
      if (body.action === "resume") paused = false;
      if (body.action === "seek") seek = body.positionMs;
      if (body.action === "clear") queued = false;
    }
    return r.fulfill({ status: 204 });
  });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, s = qa.state();
    s.voiceSnapshot = { state: "active", channelId: "qa-voice", selfSessionId: "qa-self", participants: [], muted: false, cameraOn: false, screenSharing: false };
    qa.render();
  });
  const music = page.getByRole("button", { name: "Музыка канала", exact: true });
  const leaveButton = page.locator('.voice-strip [data-voice-action="leave"]');
  const panelColor = await page.locator(".ch-panel").evaluate(el => getComputedStyle(el).backgroundColor);
  await expect(music).toHaveCSS("background-color", panelColor);
  await expect(leaveButton).toHaveCSS("background-color", panelColor);
  await expect(leaveButton).toHaveCSS("width", "34px");
  for (const width of [800, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(music).toHaveText("Музыка канала");
    const leave = (await leaveButton.boundingBox())!;
    const row = (await music.boundingBox())!;
    expect(row.y).toBeGreaterThanOrEqual(leave.y + leave.height);
    expect(row.width).toBeGreaterThan(140);
  }
  await music.click();
  await page.locator("[data-add=fixture]").click();
  await expect(page.locator(".music-queue ol")).toContainText(track.title);
  await page.locator("[data-action=pause]").click();
  await expect(page.locator("[data-action=resume]")).toBeVisible();
  await page.locator(".music-seek input").fill("0:24");
  await page.locator(".music-seek button").click();
  await expect.poll(() => seek).toBe(24000);
  await page.locator("[data-action=resume]").click();
  await expect(page.locator("[data-action=pause]")).toBeVisible();
  await page.locator("[data-action=clear]").click();
  await expect(page.locator(".music-queue ol")).toContainText("пуста");
  await expect(page.locator("[data-add=fixture]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".music-dialog")).toHaveCount(0);
  await page.locator('[data-ch="qa-voice"]').click();
  await page.locator("#rail-channels").click();
  await expect(page.locator(".channel-header").getByRole("button", { name: "Музыка канала" })).toBeVisible();
  await music.click();
  await expect(page.locator(".music-dialog")).toBeVisible();
});
