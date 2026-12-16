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
  await page.locator('[data-open-catalog="effect"]').click();
  await page.locator('label:has(input[name="ps-effect"][value="rain"])').click();
  await expect(page.locator(".settings-profile-head .profile-effect-rain")).toHaveCount(1);
  for (const width of [800, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.locator(".settings-content-body").evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  }
  await page.locator('[data-settings-tab="appearance"]').click();
  await page.locator('.settings-exit-dialog button[value="discard"]').click();
  await page.locator('#ap-theme-catalog').click();
  await page.locator(".theme-forest").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "forest");
  await page.locator('#ap-theme-catalog').click();
  await page.locator("#ap-motion").check();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "forest");
  await expect(page.locator("html")).toHaveAttribute("data-reduce-motion", "");
});

test("notification sound and ringtone keep separate local files after restart", async ({ page }) => {
  const settings = async () => page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().modal = "settings"; qa.state().settings.tab = "notifications"; qa.render();
  });
  const wav = Buffer.alloc(44 + 1600);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(1600, 40);
  await settings();
  for (const [slot, id] of [["notification","sound"],["ring","ring"]]) {
    await page.locator(`[data-audio-file="${slot}"]`).setInputFiles({name: slot+".wav", mimeType:"audio/wav", buffer:wav});
    await expect(page.locator(`#notif-${id}-kind`)).toHaveValue("custom");
  }
  await page.reload();
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(10));
  await settings();
  for (const [slot,id] of [["notification","sound"],["ring","ring"]]) {
    await expect(page.locator(`#notif-${id}-kind option:checked`)).toHaveText(slot+".wav");
    const duration = await page.evaluate(async slot => {
      const path = "/src/app/customAlertAudio.ts";
      const ctx = new AudioContext();
      try { return (await (await import(path)).alertBuffer(slot,ctx)).duration; } finally { await ctx.close(); }
    }, slot);
    expect(duration).toBeCloseTo(0.1);
  }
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
  await page.locator("#ap-theme-catalog").click();
  await page.locator(".theme-prism").click();
  await page.locator("#ap-theme-catalog").click();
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

test("personal alerts and workspace mentions have independent badges", async ({ page }) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, s = qa.state();
    const base = {createdAt:new Date().toISOString(), payload:{actorId:"qa-user-1"}};
    s.notifications = [{...base,id:"request",kind:"friend_request"},
      {...base,id:"ping",kind:"mention",payload:{workspaceId:"qa-ws",channelId:"other"}}];
    qa.render();
  });
  const personal = page.locator("#ws-rail-dm");
  await expect(personal.locator(".ws-rail-badge")).toHaveText("1");
  await personal.click();
  await page.locator('[data-personal-event="request"]').click();
  await expect(page.locator('[data-friends-tab="pending"]')).toHaveClass(/active/);
  await expect(personal.locator(".ws-rail-badge")).toHaveCount(0);
  await expect(page.locator('[data-ws="qa-ws"] .ws-rail-badge')).toHaveText("1");
});

test("channel player uses shared commands and retains the local search during state refresh", async ({ page }, testInfo) => {
  await page.route("**/api/v1/music/config", r => r.fulfill({ json: { enabled: true } }));
  const track = { id: "fixture", durationMs: 120000, title: "Тестовая запись — Четвёртая часть", source: "local", provider: "RUTUBE", sourcePage: "https://rutube.ru/video/00000000000000000000000000000000/" };
  const onlineTrack = { id: "remote-fixture", title: "Тестовая запись · live", source: "remote" };
  const added: string[] = [];
  const queueNames = ["Маяк", "Тихая вода", "До рассвета", "Пятый причал", "Полярный круг"];
  const longQueue = Array.from({length: 20}, (_, i) => ({
    ...track, id: "queued-" + i, entryId: "occurrence-" + i, title: i === 0 ? track.title : queueNames[i % queueNames.length] + " · " + (1 + Math.floor(i / 5)),
  }));
  let releaseSearch!: () => void;
  const pendingSearch = new Promise<void>(resolve => { releaseSearch = resolve; });
  let releaseAdd!: () => void;
  const pendingAdd = new Promise<void>(resolve => { releaseAdd = resolve; });
  let paused = false, seek = 0, queued = false, preparing = false;
  let current = track;
  let catalogAvailable = false;
  await page.route("**/channels/qa-voice/music*", async r => {
    const req = r.request(), query = new URL(req.url()).searchParams;
    if (req.method() === "GET" && query.has("query") && !catalogAvailable) {
      return r.fulfill({ status: 503, json: { code: "internal_error", message: "music is unavailable" } });
    }
    if (req.method() === "GET" && query.get("query") === "Тестовая") await pendingSearch;
    if (req.method() === "GET") return r.fulfill({ json: {
      items: query.has("query") ? [track, onlineTrack] : [],
      queue: queued ? longQueue : [], playing: queued ? { ...current, state: preparing ? "loading" : paused ? "paused" : "playing", positionMs: seek } : undefined
    } });
    if (req.method() === "PUT") { added.push(req.postDataJSON().id); await pendingAdd; queued = true; }
    if (req.method() === "PATCH") {
      const body = req.postDataJSON();
      if (body.action === "pause") paused = true;
      if (body.action === "resume") paused = false;
      if (body.action === "seek") seek = body.positionMs;
      if (body.action === "clear") queued = false;
      if (body.action === "remove" || body.action === "play_now") {
        const index = longQueue.findIndex(track => track.entryId === body.entryId);
        if (index >= 0) {
          const [selected] = longQueue.splice(index, 1);
          if (body.action === "play_now") current = selected!;
        }
      }
    }
    return r.fulfill({ status: 204 });
  });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, s = qa.state();
    s.voiceSnapshot = { state: "active", channelId: "qa-voice", selfSessionId: "qa-self", participants: [], muted: false, cameraOn: false, screenSharing: false };
    qa.render();
  });
  const music = page.getByRole("button", { name: "Музыка", exact: true });
  const leaveButton = page.locator('.voice-strip [data-voice-action="leave"]');
  const panelColor = await page.locator(".ch-panel").evaluate(el => getComputedStyle(el).backgroundColor);
  await expect(music).toBeVisible();
  await expect(music.locator("svg:first-child")).toBeVisible();
  await expect(music).not.toHaveCSS("background-color", panelColor);
  await expect(music).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(leaveButton).toHaveCSS("background-color", panelColor);
  await expect(leaveButton).toHaveCSS("width", "34px");
  for (const width of [800, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(music).toHaveText("Музыка");
    const leave = (await leaveButton.boundingBox())!;
    const row = (await music.boundingBox())!;
    expect(row.y).toBeGreaterThanOrEqual(leave.y + leave.height);
    expect(row.width).toBeGreaterThan(140);
  }
  await music.click();
  const player = page.locator("dialog.music-dialog");
  await expect(player.getByText("Не удалось открыть каталог музыки.")).toBeVisible();
  await expect(player.getByText("Ничего не найдено")).toHaveCount(0);
  const retry = player.getByRole("button", { name: "Повторить" });
  await expect(retry.locator("svg")).toBeVisible();
  await expect(retry).toHaveCSS("border-top-width", "0px");
  await expect(player.locator(".music-feedback")).toBeInViewport({ ratio: 0.99 });
  catalogAvailable = true;
  await retry.locator("svg").click();
  await expect(player.locator(".music-feedback")).toBeHidden();
  await page.locator("#send-form textarea").fill("Текст во время воспроизведения");
  await page.keyboard.press("Escape");
  await expect(player).toBeVisible();
  expect(await player.evaluate(el => el.matches(":modal"))).toBe(false);
  const grip = (await player.locator("[data-grip]").boundingBox())!;
  await expect(player.locator("[data-grip]")).not.toHaveAttribute("title", /.+/);
  await page.mouse.move(grip.x + 12, grip.y + 8);
  await page.mouse.down();
  await page.mouse.move(grip.x - 100, grip.y - 44, { steps: 4 });
  await page.mouse.up();
  expect((await player.locator("[data-grip]").boundingBox())!.x).toBeLessThan(grip.x - 80);
  const expanded = (await player.boundingBox())!;
  await page.mouse.move(expanded.x + expanded.width - 8, expanded.y + expanded.height - 8);
  await page.mouse.down();
  await page.mouse.move(expanded.x + expanded.width - 54, expanded.y + expanded.height - 28, {steps: 4});
  await page.mouse.up();
  expect((await player.boundingBox())!.width).toBeLessThan(expanded.width - 25);
  const smaller = (await player.boundingBox())!;
  await page.mouse.move(smaller.x + smaller.width - 8, smaller.y + smaller.height - 8);
  await page.mouse.down();
  await page.mouse.move(smaller.x + expanded.width - 4, smaller.y + expanded.height + 70, {steps: 4});
  await page.mouse.up();
  await expect(player.locator("[data-source]")).toHaveCount(0);
  await player.getByRole("searchbox").fill("Тестовая");
  await expect(player.getByRole("status").filter({hasText:"Ищем треки"})).toBeVisible();
  await expect(player.locator(".music-results")).toBeHidden();
  releaseSearch();
  await expect(player.locator(".music-origin.local")).toHaveText("На сервере");
  await expect(player.locator(".music-origin.online")).toHaveText("Онлайн");
  await expect(player.locator(".music-result-meta").first()).toContainText("На сервере");
  await expect(player.locator(".music-result-meta").first().locator(".music-duration")).toHaveText("2:00");
  const search = player.getByRole("searchbox");
  const originalSearch = await search.elementHandle();
  for (const [locale, placeholder, heading, empty, badge, close] of [
    ["en", "Song or artist", "Up next", "Queue is empty", "Library", "Close"],
    ["ru", "Песня или исполнитель", "Дальше", "Очередь пуста", "На сервере", "Закрыть"],
  ] as const) {
    await page.locator("#open-profile").click();
    await page.locator('[data-settings-tab="language"]').click();
    await page.locator("#settings-locale").selectOption(locale, { force: true });
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await page.locator(".settings-close").click();
    await expect(search).toHaveAttribute("placeholder", placeholder);
    await expect(search).toHaveValue("Тестовая");
    expect(await search.evaluate((el, original) => el === original, originalSearch)).toBe(true);
    await expect(player.locator(".music-queue h3")).toContainText(heading);
    await expect(player.locator("[data-empty]")).toHaveText(empty);
    await expect(player.locator(".music-origin.local")).toHaveText(badge);
    await expect(player.locator("[data-close]")).toHaveAccessibleName(close);
    await expect(player.locator(".music-results")).toContainText(track.title);
  }
  await player.locator("[data-add=remote-fixture]").click();
  await expect(player.locator("[data-add=remote-fixture]")).toHaveText("Добавляем…");
  await expect(player.locator("[data-state]").first()).toHaveText("Добавляем…");
  await expect.poll(() => added).toEqual(["remote-fixture"]);
  preparing = true;
  releaseAdd();
  await expect(player.locator("[data-add=remote-fixture]")).toHaveText("Добавлено");
  await expect(player.locator(".music-track-info [data-state]")).toHaveText("Подготовка аудио…");
  preparing = false;
  await page.locator("[data-add=fixture]").click();
  await expect.poll(() => added).toEqual(["remote-fixture", "fixture"]);
  await expect(page.locator(".music-queue ol")).toContainText(track.title);
  const queue = player.locator(".music-queue ol");
  await expect(queue.locator("li")).toHaveCount(20);
  await expect(player.locator("[data-count]")).toHaveText("20");
  expect(await queue.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await queue.locator("li").last().scrollIntoViewIfNeeded();
  await expect(queue.locator("li").last()).toBeInViewport();
  await expect(player.getByRole("searchbox")).toBeInViewport();
  await queue.evaluate(el => el.scrollTop = 0);
  const wheelBox = (await queue.boundingBox())!;
  await page.mouse.move(wheelBox.x + 55, wheelBox.y + wheelBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(wheelBox.x + 55, wheelBox.y + wheelBox.height / 2 - 12, {steps: 4});
  const partial = await queue.evaluate(el => el.scrollTop);
  expect(partial).toBeGreaterThan(0);
  expect(partial).toBeLessThan(34);
  await page.mouse.move(wheelBox.x + 55, wheelBox.y + wheelBox.height / 2 - 62, {steps: 4});
  await page.mouse.up();
  await queue.press("Home");
  await expect.poll(() => queue.evaluate(el => el.scrollTop)).toBe(0);
  await queue.press("End");
  await expect(queue.locator("li").last()).toHaveAttribute("data-center", "");
  await expect.poll(() => queue.evaluate(el => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop))).toBeLessThan(2);
  await expect.poll(() => queue.evaluate(el => el.getBoundingClientRect().bottom - el.lastElementChild!.getBoundingClientRect().bottom)).toBeLessThan(17);
  await queue.press("Home");
  await expect.poll(() => queue.evaluate(el => el.scrollTop)).toBe(0);
  await expect(queue.locator("li").first()).toHaveAttribute("data-center", "");
  await expect.poll(() => queue.evaluate(el => el.firstElementChild!.getBoundingClientRect().top - el.getBoundingClientRect().top)).toBeLessThan(17);
  await queue.evaluate(el => el.scrollTo({top: 9 / (el.children.length - 1) * (el.scrollHeight - el.clientHeight), behavior: "instant"}));
  const promote = queue.locator('[data-play-now="occurrence-9"]');
  await expect(queue.locator("li[data-center] [data-play-now]")).toHaveAttribute("data-play-now", "occurrence-9");
  const chosenTitle = longQueue[9]!.title;
  const promoted = page.waitForRequest(req => req.method() === "PATCH" && req.postDataJSON()?.action === "play_now");
  await promote.click();
  expect((await promoted).postDataJSON().entryId).toBe("occurrence-9");
  await expect(player.locator("[data-playing]")).toHaveText(chosenTitle);
  await expect(queue.locator("li")).toHaveCount(19);
  await queue.press("Home");
  await expect.poll(() => queue.evaluate(el => el.scrollTop)).toBe(0);
  const remove = queue.locator('[data-remove="occurrence-0"]');
  await remove.click();
  await expect(queue.locator("li")).toHaveCount(18);
  await player.evaluate(el => el.style.setProperty("--music-full-width", "275px"));
  expect((await player.boundingBox())!.width).toBeGreaterThanOrEqual(414);
  await expect(player.locator("[data-playing]")).toHaveCSS("white-space", "normal");
  await expect(player.locator("[data-playing]")).toHaveCSS("-webkit-line-clamp", "2");
  expect(await player.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await player.evaluate(el => el.style.removeProperty("--music-full-width"));
  const beforeTall = (await player.boundingBox())!;
  const resultsHeight = async () => (await player.locator(".music-results").boundingBox())!.height;
  const beforeResults = await resultsHeight();
  await player.locator("[data-resize=n]").hover();
  await page.mouse.down();
  await page.mouse.move(beforeTall.x + beforeTall.width / 2, beforeTall.y - 140, {steps: 4});
  await page.mouse.up();
  expect((await player.boundingBox())!.height).toBeGreaterThan(beforeTall.height + 40);
  expect(await resultsHeight()).toBeGreaterThan(beforeResults + 35);
  await player.locator(".music-window-body").evaluate(el => el.scrollTop = 0);
  await expect(player.locator("[data-add=remote-fixture]")).toHaveText("В очередь");
  const list = await player.locator(".music-results").evaluate(el => {
    const extra = Array.from({length: 14}, () => el.firstElementChild!.cloneNode(true) as HTMLElement);
    el.append(...extra);
    const metrics = {height: el.clientHeight, total: el.scrollHeight, bottom: el.getBoundingClientRect().bottom};
    extra.forEach(row => row.remove());
    return metrics;
  });
  expect(list.total).toBeGreaterThan(list.height);
  expect(list.height).toBeGreaterThan(beforeResults + 35);
  const tall = (await player.boundingBox())!;
  expect(list.bottom).toBeLessThanOrEqual(tall.y + tall.height);
  await player.screenshot({path:testInfo.outputPath("player-full.png")});
  await player.getByRole("button", {name: "Свернуть плеер"}).click();
  await expect(player.getByRole("searchbox")).toBeHidden();
  await expect(player.locator("[data-up-next]")).toContainText(longQueue[0].title);
  const compact = (await player.boundingBox())!;
  const west = player.locator("[data-resize=w]");
  await expect(west).toHaveCSS("cursor","ew-resize");
  await west.hover();
  await page.mouse.down();
  await page.mouse.move(compact.x - 100, compact.y + compact.height / 2, {steps: 4});
  await page.mouse.up();
  const wide = (await player.boundingBox())!;
  expect(wide.width).toBeGreaterThan(compact.width + 80);
  expect(Math.abs(wide.x + wide.width - compact.x - compact.width)).toBeLessThan(2);
  expect((await player.boundingBox())!.height).toBeLessThan(110);
  await player.screenshot({path:testInfo.outputPath("player-compact.png")});
  await player.getByRole("button", {name: "Развернуть плеер"}).click();
  await player.getByRole("button", {name: "Свернуть плеер"}).click();
  expect((await player.boundingBox())!.width).toBe(wide.width);
  await player.getByRole("button", {name: "Развернуть плеер"}).click();
  await expect(player.getByRole("searchbox")).toHaveValue("Тестовая");
  await page.locator("[data-action=pause]").click();
  await expect(page.locator("[data-action=resume]")).toBeVisible();
  const timeline = player.getByRole("slider", { name: "Позиция воспроизведения" });
  await timeline.fill("24000");
  await expect.poll(() => seek).toBe(24000);
  await expect(timeline).toHaveValue("24000");
  await expect.poll(() => timeline.evaluate(el => el.style.getPropertyValue("--val"))).toContain("20%");
  await page.locator("[data-action=resume]").click();
  await expect(page.locator("[data-action=pause]")).toBeVisible();
  await page.locator("[data-action=clear]").click();
  await expect(page.locator(".music-queue [data-empty]")).toBeVisible();
  await expect(page.locator("[data-add=fixture]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".music-dialog")).toHaveCount(0);
  await page.locator('[data-ch="qa-voice"]').click();
  await page.locator("#rail-channels").click();
  await expect(page.locator(".channel-header").getByRole("button", { name: "Музыка" })).toBeVisible();
  await music.click();
  await expect(page.locator(".music-dialog")).toBeVisible();
  // Bot was disconnected: simulate the next fresh playback in the same open window.
  paused = true; queued = true; seek = 0;
  await expect(timeline).toBeVisible();
  await expect(timeline).toHaveValue("0");
  await expect.poll(() => timeline.evaluate(el => el.style.getPropertyValue("--val"))).toBe("calc(0% + 8px)");
  seek = 60000;
  await expect(timeline).toHaveValue("60000");
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().voiceSnapshot = null; qa.render();
  });
  await expect(player).toHaveCount(0);
  seek = 0;
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().voiceSnapshot = {state:"active",channelId:"qa-voice",selfSessionId:"qa-self",participants:[],muted:false,cameraOn:false,screenSharing:false};
    qa.render();
  });
  await music.click();
  await expect(timeline).toHaveValue("0");
  await expect.poll(() => timeline.evaluate(el => el.style.getPropertyValue("--val"))).toBe("calc(0% + 8px)");
});
