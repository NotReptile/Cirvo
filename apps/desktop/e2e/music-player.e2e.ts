import { expect, test, type Page } from "@playwright/test";

const endpoint = "**/channels/qa-voice/music";
const local = { id: "studio", title: "Северный свет — Маяк", source: "local", durationMs: 196000 };
const remote = {
  id: "live", source: "remote", durationMs: 282000,
  title: "Северный свет — Маяк · Оркестровая версия с фестиваля «Белые ночи» (Live in Helsinki, 2025)",
};

async function open(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    qa.state().voiceSnapshot = { state: "active", channelId: "qa-voice", selfSessionId: "self",
      participants: [], muted: false, cameraOn: false, screenSharing: false };
    qa.render();
  });
  await page.locator(".voice-strip .music-launch").click();
  const player = page.locator(".music-dialog");
  await expect(player).toBeVisible();
  return player;
}

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/music/config", r => r.fulfill({ json: { enabled: true } }));
});

test("плеер скрыт в настройках, сохраняет форму и показывает название без дублирующей подсказки", async ({ page }, info) => {
  const short = {...local, id:"short", title:"Утро", durationMs:90000};
  await page.route(endpoint + "*", route => route.fulfill({ json: {
    items: [local,short], queue: [], musicShowUploader: false, playing:{ ...remote, state:"playing",positionMs:2000 },
  }}));
  const player = await open(page);
  const track = player.locator("[data-playing]");
  await expect(track).toHaveText(remote.title);
  expect(await track.getAttribute("title")).toBeNull();
  await expect(player.locator("[data-filters]")).toBeHidden();
  await player.locator(".music-search [data-order]").selectOption("shortest");
  await expect(player.locator("[data-track]").first()).toHaveAttribute("data-track","short");
  await player.screenshot({path:info.outputPath("player-sort.png")});
  for (const compact of [false,true]) {
    if (compact) await player.locator("[data-collapse]").click();
    await page.evaluate(() => {
      const qa = (window as any).__CIRVO_QA__;
      qa.state().settings.tab = "profile";
      qa.state().modal = "settings";
      qa.render();
    });
    await expect(player).toBeHidden();
    await expect(player).toHaveAttribute("open","");
    await page.evaluate(() => {
      const qa = (window as any).__CIRVO_QA__;
      qa.state().modal = null;
      qa.render();
    });
    await expect(player).toBeVisible();
    expect(await player.evaluate(node => node.hasAttribute("data-compact"))).toBe(compact);
    await expect(track).toHaveText(remote.title);
    await expect(player.locator("[data-order]")).toHaveValue("shortest");
  }
});

test("scrubbing previews the target immediately through a poll, then seeks once on release", async ({ page }, testInfo) => {
  let positionMs = 18000;
  const seeks: number[] = [];
  let confirm!: () => void;
  const waitForServer = new Promise<void>(resolve => { confirm = resolve; });
  await page.route(endpoint + "*", async route => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON();
      expect(body.action).toBe("seek");
      seeks.push(body.positionMs);
      await waitForServer;
      positionMs = body.positionMs;
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({json: {items: [local], queue: [], playing: { ...local, positionMs, state: "playing" }}});
  });
  const player = await open(page);
  const slider = player.getByRole("slider", { name: "Позиция воспроизведения" });
  const time = player.locator("[data-position]");
  await expect(slider).toBeVisible();
  await expect(player.locator("form")).toHaveCount(0);
  const box = (await slider.boundingBox())!;
  const point = (fraction: number) => box.x + 8 + (box.width - 16) * fraction;
  await page.mouse.move(point(.25), box.y + box.height / 2);
  await page.mouse.down();
  await expect(time).toHaveText("0:49 / 3:16");
  await page.mouse.move(point(.75), box.y + 28, {steps: 12});
  expect(await time.textContent()).toBe("2:27 / 3:16");
  await expect(slider).toHaveAttribute("aria-valuetext", "2:27 / 3:16");
  // The older API doesn't attach an entryId to playback.
  positionMs = 24000;
  await page.waitForResponse(endpoint);
  await player.screenshot({path:testInfo.outputPath("seek-preview.png")});
  await expect(slider).toHaveValue("147000");
  await expect(time).toHaveText("2:27 / 3:16");
  expect(seeks).toEqual([]);
  await page.mouse.up();
  await expect.poll(() => seeks).toEqual([147000]);
  // Trigger a catalog repaint while PATCH is pending.
  await player.getByRole("searchbox").fill("Север");
  await page.waitForResponse(response => response.url().includes("/music?query="));
  await expect(time).toHaveText("2:27 / 3:16");
  await expect(slider).toHaveValue("147000");
  const synced = page.waitForResponse(response => response.url().endsWith("/qa-voice/music") && response.request().method() === "GET");
  confirm();
  await synced;
  await expect(slider).toHaveValue("147000");
  expect(seeks).toEqual([147000]);
});

test("the 15 second steps respect the same range as the slider", async ({page}) => {
  const targets: number[] = [];
  const playing = { ...local, positionMs: local.durationMs - 2500, state: "paused", entryId: "song" };
  await page.route(endpoint + "*", route => {
    if (route.request().method() === "PATCH") {
      targets.push(route.request().postDataJSON().positionMs);
      playing.positionMs = 5000;
      return route.fulfill({ json: { entryId: playing.entryId } });
    }
    return route.fulfill({json: {items: [], queue: [], playing}});
  });
  const player = await open(page);
  await player.locator('[data-step="15"]').click();
  await expect(player.getByRole("slider")).toHaveValue("5000");
  await player.locator('[data-step="-15"]').click();
  await expect.poll(() => targets).toEqual([local.durationMs, 0]);
});

test("escape and a new occurrence of the same song cancel a pending drag", async ({page}) => {
  const playing = { ...local, positionMs: 20000, entryId: "one", state: "paused" };
  const seeks: number[] = [];
  await page.route(endpoint + "*", route => {
    if (route.request().method() === "PATCH") seeks.push(route.request().postDataJSON().positionMs);
    return route.fulfill({json: {items: [], queue: [], playing}});
  });
  const player = await open(page);
  const slider = player.getByRole("slider");
  await expect(slider).toHaveValue("20000");
  const box = (await slider.boundingBox())!;
  for (const cancel of ["escape", "replacement"]) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(slider).toHaveValue("98000");
    if (cancel === "escape") await page.keyboard.press("Escape");
    else {
      playing.entryId = "two";
      playing.positionMs = 4000;
      await page.waitForResponse(endpoint);
    }
    await expect(slider).toHaveValue(String(playing.positionMs));
    await page.mouse.move(box.x + box.width - 80, box.y, {steps: 8});
    await page.mouse.up();
    await expect(slider).toHaveValue(String(playing.positionMs));
  }
  await slider.press("ArrowRight");
  await expect.poll(() => seeks).toEqual([5000]);
});

test("held keys preview a single seek and a slow reply cannot undo a later seek", async ({page}) => {
  const playing = { ...local, positionMs: 10000, entryId: "start", state: "paused" };
  const seeks: number[] = [];
  const revisions: string[] = [];
  let confirm!: () => void;
  const waitForServer = new Promise<void>(resolve => { confirm = resolve; });
  let releasePoll!: () => void;
  const waitingPoll = new Promise<void>(resolve => { releasePoll = resolve; });
  await page.route(endpoint + "*", async route => {
    if (route.request().method() === "PATCH") {
      const { positionMs: target, entryId } = route.request().postDataJSON();
      revisions.push(entryId);
      seeks.push(target);
      if (target === 0) return route.fulfill({status: 409, json:{message: "rejected"}});
      playing.positionMs = target;
      playing.entryId = "ack-" + seeks.length;
      playing.title = "Updated after seek";
      await waitForServer;
      return route.fulfill({json: {entryId: playing.entryId}});
    }
    if (!new URL(route.request().url()).searchParams.has("query")) await waitingPoll;
    return route.fulfill({json: {items: [], queue: [], playing}});
  });
  const firstPoll = page.waitForRequest(endpoint);
  const player = await open(page);
  const slider = player.getByRole("slider");
  await expect(slider).toHaveValue("10000");
  await slider.focus();
  await page.keyboard.down("End");
  await expect(slider).toHaveValue("196000");
  await page.keyboard.press("Escape");
  await page.keyboard.up("End");
  await expect(slider).toHaveValue("10000");
  await firstPoll;
  for (let i = 0; i < 3; i++) await page.keyboard.down("ArrowRight");
  await expect(player.locator("[data-position]")).toHaveText("0:13 / 3:16");
  expect(seeks).toEqual([]);
  await page.keyboard.up("ArrowRight");
  await expect.poll(() => seeks).toEqual([13000]);
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("14000");
  // The pending poll sees the first seek's rotated entryId before its
  // response reaches the player. The second seek is still queued.
  releasePoll();
  await expect(player.locator("[data-playing]")).toHaveText(playing.title);
  await expect(slider).toHaveValue("14000");
  const synced = page.waitForResponse(response => response.url().endsWith("/qa-voice/music") && response.request().method() === "GET");
  confirm();
  await synced;
  await expect(slider).toHaveValue("14000");
  await slider.press("Home");
  await expect(player.locator(".music-feedback")).toBeVisible();
  await expect(slider).toHaveValue("14000");
  expect(seeks).toEqual([13000, 14000, 0]);
  expect(revisions).toEqual(["start", "ack-1", "ack-2"]);
});

test("a rejected seek cancels queued inputs without seeking into a repeated track", async ({page}) => {
  const playing = { ...local, positionMs: 50000, entryId: "first", state: "paused" };
  const writes: string[] = [];
  let release!: () => void;
  const changed = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint + "*", async route => {
    if (route.request().method() === "PATCH") {
      writes.push(route.request().postDataJSON().entryId);
      await changed;
      playing.entryId = "second";
      playing.positionMs = 0;
      return route.fulfill({status: 409, json:{error: {code: "conflict", message: "playback changed"}}});
    }
    return route.fulfill({json:{playing, items:[], queue:[]}});
  });
  const player = await open(page);
  const slider = player.getByRole("slider");
  await expect(slider).toHaveValue("50000");
  try {
    await slider.press("ArrowRight");
    await expect.poll(() => writes).toEqual(["first"]);
    await slider.press("ArrowRight");
    await expect(slider).toHaveValue("52000");
  } finally { release(); }
  await expect(player.locator(".music-feedback")).toContainText("Перемотка отменена");
  await expect(slider).toHaveValue("0");
  expect(writes).toEqual(["first"]);
});

for (const count of [6, 13]) {
  test(`queue of ${count} tracks steps one row per notch and accumulates small deltas`, async ({ page }, testInfo) => {
    const queue = Array.from({ length: count }, (_, n) => ({
      ...local, entryId: "entry-" + n, title: ["За горизонт", "В тишине", "Nightglass", "Город под водой", "Snowfall", "Последний причал"][n % 6],
    }));
    await page.route(endpoint + "*", route => route.fulfill({ json: {
      queue, items: [local, remote], playing: { ...local, entryId: "current", positionMs: 43000, state: "playing" },
    } }));
    const player = await open(page);
    const list = player.locator(".music-queue ol");
    const current = list.locator("li[data-center]");
    await expect(current).toHaveAttribute("data-entry", "entry-0");
    const extent = await list.evaluate(node => node.scrollHeight - node.clientHeight);
    expect(extent).toBeGreaterThan(0);
    await list.hover();
    // The Y component of a mostly horizontal touchpad gesture used to skip
    // the queue, then the first wheel notch would jump back to its start.
    for (let i = 0; i < 4; i++) await page.mouse.wheel(120, 25);
    expect(await list.evaluate(node => node.scrollTop)).toBe(0);
    await page.mouse.wheel(0, 120);
    await expect(current).toHaveAttribute("data-entry", "entry-1");
    await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(1);
    expect(await list.evaluate(node => node.scrollTop)).toBeLessThan(extent);
    await page.mouse.wheel(0, 120);
    await expect(current).toHaveAttribute("data-entry", "entry-2");
    await page.mouse.wheel(0, -120);
    await expect(current).toHaveAttribute("data-entry", "entry-1");
    await list.press("Home");
    await expect.poll(() => list.evaluate(node => node.scrollTop)).toBe(0);
    // A native scrollbar can take over during a smooth keyboard movement.
    const nativeRow = Math.floor(count / 2);
    await list.evaluate((node, fraction) => {
      node.dispatchEvent(new KeyboardEvent("keydown", { key: "End", cancelable: true }));
      node.scrollTop = fraction * (node.scrollHeight - node.clientHeight);
    }, nativeRow / (count - 1));
    await expect(current).toHaveAttribute("data-entry", "entry-" + nativeRow);
    await page.mouse.wheel(0, -120);
    await expect(current).toHaveAttribute("data-entry", "entry-" + (nativeRow - 1));
    await list.press("Home");
    await expect.poll(() => list.evaluate(node => node.scrollTop)).toBe(0);
    await list.evaluate(node => {
      const step = node.firstElementChild!.getBoundingClientRect().height / 10;
      for (let i = 0; i < 3; i++) node.dispatchEvent(new WheelEvent("wheel", {deltaY: step, cancelable: true}));
    });
    await expect(current).toHaveAttribute("data-entry", "entry-0");
    expect(await list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await list.evaluate(node => {
      const step = node.firstElementChild!.getBoundingClientRect().height / 10;
      for (let i = 0; i < 7; i++) node.dispatchEvent(new WheelEvent("wheel", {deltaY: step, cancelable: true}));
    });
    await expect(current).toHaveAttribute("data-entry", "entry-1");
    const retained = await current.elementHandle();
    await page.waitForResponse(response => response.url().endsWith("/qa-voice/music"));
    expect(await current.evaluate((el, before) => el === before, retained)).toBe(true);
    await player.screenshot({path:testInfo.outputPath("queue-" + count + ".png")});
    await list.press("End");
    await expect(current).toHaveAttribute("data-entry", "entry-" + (count - 1));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await list.press("Home");
    expect(await list.evaluate(node => node.scrollTop)).toBe(0);
    await list.press("ArrowDown");
    await expect(current).toHaveAttribute("data-entry", "entry-1");
    await expect(player.locator(".vinyl-disc")).toHaveCSS("animation-play-state", "paused");
    // Tab can scroll the next button into view. Arrow keys must still step
    // from that button, even if a mouse wheel moved the selection afterwards.
    await list.press("Home");
    await list.locator("li").nth(3).locator("[data-remove]").press("Tab");
    await expect(list.locator("li").nth(4).locator("[data-play-now]")).toBeFocused();
    await expect(current).toHaveAttribute("data-entry", "entry-4");
    await page.mouse.wheel(0, -120);
    await expect(current).toHaveAttribute("data-entry", "entry-3");
    await page.keyboard.press("ArrowDown");
    await expect(list.locator("li").nth(5).locator("[data-play-now]")).toBeFocused();
    await expect(current).toHaveAttribute("data-entry", "entry-5");
  });
}

test("dragging a player leaves keyboard focus and the title intact", async ({page}) => {
  await page.route(endpoint + "*", route => route.fulfill({ json:{
    items:[local], queue:[], playing:{...local, state:"playing", positionMs:1000},
  }}));
  const player = await open(page);
  const search = player.getByRole("searchbox");
  const handle = player.locator("[data-grip]");
  const title = handle.locator("strong");
  await expect(title).toHaveText(local.title);
  const start = (await title.boundingBox())!;
  await search.focus();
  await page.mouse.move(start.x + 30,start.y + 7);
  await page.mouse.down();
  await page.mouse.move(start.x - 70,start.y - 33,{steps:8});
  await expect(handle).toHaveCSS("outline-style","none");
  await page.mouse.up();
  await expect(search).toBeFocused();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
  expect((await title.boundingBox())!.x).toBeCloseTo(start.x - 100,0);
  await handle.press("ArrowRight");
  await expect(handle).toBeFocused();
  await expect(handle).toHaveCSS("outline-style","solid");
  expect((await title.boundingBox())!.x).toBeCloseTo(start.x - 84,0);
});

test("short queue with a two-pixel overflow keeps six steps and pauses in background on legacy servers", async ({page}) => {
  const queue = Array.from({length:6}, (_, i) => ({...local, entryId:"row-" + i}));
  let polls = 0;
  await page.route(endpoint + "*", route => {
    if (!new URL(route.request().url()).searchParams.has("query")) polls++;
    return route.fulfill({ json:{ items: [local], queue, playing:{...local, state:"playing", positionMs:1000} } });
  });
  const player = await open(page);
  const list = player.locator(".music-queue ol");
  await expect(list.locator("li")).toHaveCount(6);
  await expect(player.locator("[data-filters]")).toBeHidden();
  await expect(player.locator("[data-delete-track]")).toHaveCount(0);
  await player.evaluate(element => {
    const list = element.querySelector("ol")!;
    const height = element.getBoundingClientRect().height + list.scrollHeight - list.clientHeight - 2;
    element.style.setProperty("--music-full-height", height + "px");
  });
  await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(2);
  await list.hover();
  for (let i = 1; i < 6; i++) {
    await page.mouse.wheel(0,120);
    await expect(list.locator("[data-center]")).toHaveAttribute("data-entry", "row-" + i);
  }
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(player.locator(".vinyl-disc")).toHaveCSS("animation-play-state", "paused");
  const before = polls;
  await page.waitForTimeout(2000); // Longer than one 1.8 s state poll.
  expect(polls).toBe(before);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => polls).toBeGreaterThan(before);
  await expect(list.locator("[data-center]")).toHaveAttribute("data-entry", "row-5");
});

test("full titles before enqueue, pending save, catalog refresh and confirmed server removal", async ({ page }, testInfo) => {
  let state: "empty" | "pending" | "ready" = "empty";
  let adds = 0, deletes = 0, deny = true;
  const saved = { ...remote, source: "local", id: "saved", canDelete: true };
  await page.route(endpoint + "*", route => {
    const req = route.request();
    if (req.method() === "PUT") {
      expect(req.postDataJSON()).toEqual({id: remote.id, query: "Маяк"});
      adds++;
      state = "pending";
      return route.fulfill({ status: 204 });
    }
    const search = new URL(req.url()).searchParams;
    const items = search.get("query") ? [remote, local] : state === "ready" ? [saved, local] : [local];
    return route.fulfill({ json: {
      libraryRevision: state, items: search.has("query") ? items : [], queue: [],
      downloads: state === "pending" ? [{ ...remote, status: state }] : [],
    } });
  });
  await page.route(endpoint + "/library/saved", route => {
    expect(route.request().method()).toBe("DELETE");
    deletes++;
    if (deny) return route.fulfill({ status: 409, json: { code: "conflict", message: "in use" } });
    state = "empty";
    return route.fulfill({ status: 204 });
  });
  const player = await open(page);
  const search = player.getByRole("searchbox");
  await search.fill("Маяк");
  const title = player.locator("[data-title-toggle=live]");
  const text = title.locator("span");
  await expect(title).toHaveAttribute("aria-expanded", "false");
  await expect(player.locator("[data-track=live] .music-duration")).toHaveText("4:42");
  await title.press("Enter");
  await expect(title).toHaveAttribute("aria-expanded", "true");
  await expect(text).toHaveText(remote.title);
  expect(await text.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThan(2);
  expect(adds).toBe(0);
  await player.screenshot({path:testInfo.outputPath("full-title.png")});
  await player.locator("[data-add=live]").click();
  await expect.poll(() => adds).toBe(1);
  await search.clear();
  await expect(player.locator("[data-download-status=pending]")).toContainText(remote.title);
  await expect(player.locator("[data-delete-track]")).toHaveCount(0);
  await player.screenshot({path:testInfo.outputPath("saving.png")});
  state = "ready";
  const remove = player.locator("[data-delete-track=saved]");
  await expect(remove).toBeVisible();
  await expect(player.locator("[data-download-status]")).toHaveCount(0);
  await expect(player.locator("[data-track=saved]")).toHaveCount(1);
  await remove.click();
  await expect(page.locator(".dlg-body")).toContainText(remote.title);
  await page.locator(".dlg-cancel").click();
  expect(deletes).toBe(0);
  await remove.click();
  await page.locator(".dlg-confirm").click();
  await expect(player.locator(".music-feedback")).toContainText("в очереди");
  await expect(remove).toBeVisible();
  deny = false;
  await remove.click();
  await page.locator(".dlg-confirm").click();
  await expect.poll(() => deletes).toBe(2);
  await expect(player.locator("[data-track=saved]")).toHaveCount(0);
  await expect(player.locator("[data-track=studio]")).toBeVisible();
});

test("library filters, creator credits, local search and private attribution", async ({page}, testInfo) => {
  const artist = "Северный свет";
  const alex = {id: "creator42", displayName: "Алекс <Alex>"};
  const today = new Date().toISOString();
  const library = [
    { ...local, artist, addedAt: "2020-05-04T12:00:00Z", addedBy: alex },
    { ...local, id: "archive", title: "Залив", durationMs: 0 },
    { ...local, id: "concert", artist, title: artist + " — Маяк (Live)", durationMs: 271000, addedAt: today, addedBy: alex },
    { ...local, id: "mix", artist: "Skybound", title: "Aerial", durationMs: 102000, addedAt: today,
      addedBy: {id: "guest1", displayName: "Urban"} },
  ];
  let visibleCreator = true, globalSearches = 0;
  await page.route(endpoint + "*", route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("query")) globalSearches++;
    // Keep stale author fields in the response to verify client-side removal.
    return route.fulfill({ json: {
      items: params.get("library") === "all" ? library : [], queue: [],
      musicShowUploader: visibleCreator, libraryRevision: "same",
    } });
  });
  const player = await open(page);
  const titleIds = () => player.locator("[data-track]").evaluateAll(rows => rows.map(row => row.getAttribute("data-track")));
  const toggle = player.locator("[data-filters]");
  const show = player.locator("[data-filter-show]");
  await player.locator("[data-track-info=studio]").click();
  const info = player.locator("[data-track=studio] .music-record-info");
  await expect(info).toContainText(alex.displayName);
  await expect(info).toContainText("2020");
  await expect(info.locator("alex")).toHaveCount(0);
  await player.locator("[data-track-info=archive]").click();
  await expect(player.locator("[data-track=archive] .music-record-info")).toContainText("Неизвестно");
  await player.screenshot({path:testInfo.outputPath("credits.png")});
  await toggle.click();
  await player.locator("[data-uploader]").selectOption("creator42");
  await player.locator("[data-artist]").fill("Север");
  await player.locator("[data-days]").selectOption("7");
  await expect(show).toHaveText("Показать · 1");
  await player.screenshot({path:testInfo.outputPath("filters.png")});
  await show.click();
  expect(await titleIds()).toEqual(["concert"]);
  await expect(player.getByRole("searchbox")).toHaveAccessibleName("Поиск в медиатеке");
  await toggle.click();
  await player.locator("[data-days]").selectOption("");
  await player.locator("[data-order]").selectOption("newest");
  await player.locator("[data-order]").press("Escape");
  await expect(player).toBeVisible();
  expect(await titleIds()).toEqual(["concert", "studio"]);
  await player.getByRole("searchbox").fill("маяк live");
  expect(await titleIds()).toEqual(["concert"]);
  await player.getByRole("searchbox").clear();
  await toggle.click();
  await player.locator(".music-filters [data-filter-reset]").click();
  await player.locator("[data-order]").selectOption("shortest");
  await show.click();
  expect(await titleIds()).toEqual(["mix", "studio", "concert", "archive"]);
  expect(globalSearches).toBe(0);
  await player.locator("[data-track-info=studio]").click();
  visibleCreator = false;
  await expect(info).not.toContainText(alex.displayName);
  await expect(info).toContainText("2020");
  await toggle.click();
  await expect(player.locator("[data-uploader]")).toBeHidden();
  await expect(player).not.toContainText(alex.displayName);
  await player.locator("[data-order]").selectOption("oldest");
  await show.click();
  expect(await titleIds()).toEqual(["studio", "concert", "mix", "archive"]);
  await player.locator(".music-filter-status [data-filter-reset]").click();
  await expect(player.getByRole("searchbox")).toHaveAccessibleName("Песня или исполнитель");
  expect(await titleIds()).toEqual(library.map(t => t.id));
});

test("library pages limit rendered rows and only load visible artwork", async ({page}) => {
  const items = Array.from({length: 183}, (_, n) => ({
    ...local, title: "Песня " + (n + 1), id: "song-" + n, artwork: "library:" + n.toString(16).padStart(64,"0"),
  }));
  const requested = new Set<string>();
  await page.route(endpoint + "/covers/*", route => {
    requested.add(route.request().url());
    return route.fulfill({status:404});
  });
  await page.route(endpoint + "*", route => route.fulfill({json: {items, queue: [], musicShowUploader: false, libraryRevision: "one"}}));
  const player = await open(page);
  await expect(player.locator("[data-track]")).toHaveCount(80);
  await expect.poll(() => requested.size).toBeGreaterThan(0);
  expect(requested.size).toBeLessThan(12);
  await expect(player.locator("[data-page-prev]")).toBeDisabled();
  await player.locator("[data-page-next]").click();
  await expect(player.locator("[data-track]").first()).toHaveAttribute("data-track","song-80");
  await player.locator("[data-page]").selectOption("2");
  await expect(player.locator("[data-track]")).toHaveCount(23);
  await expect(player.locator("[data-page-next]")).toBeDisabled();
  await expect(player.locator("[data-track]").first()).toHaveAttribute("data-track","song-160");
  await player.locator("[data-page-prev]").click();
  await expect(player.locator("[data-track]").first()).toHaveAttribute("data-track","song-80");
  await expect(player.locator("[data-filters]")).toBeHidden();
  await player.locator(".music-search [data-order]").selectOption("longest");
  await expect(player.locator(".music-filters")).toBeHidden();
  await expect(player.locator("[data-page]")).toHaveValue("0");
});

test("library changes never replace a search or its expanded result", async ({ page }, testInfo) => {
  let revision = "1", calls = 0;
  await page.route(endpoint + "*", route => {
    const query = new URL(route.request().url()).searchParams.get("query");
    if (query) calls++;
    return route.fulfill({ json: { libraryRevision: revision, items: query ? [remote] : [local],
      queue: [], downloads: [{id:"failed", title: "Запись из зала", status:"error"}] } });
  });
  const player = await open(page);
  await expect(player.locator("[data-download-status=error]")).toContainText("Не удалось сохранить");
  await player.getByRole("searchbox").fill("Live");
  const title = player.locator("[data-title-toggle=live]");
  await title.click();
  revision = "2";
  await page.waitForResponse(response => response.url().endsWith("/qa-voice/music"));
  await expect(title).toHaveAttribute("aria-expanded", "true");
  await expect(player.locator("[data-track=studio]")).toHaveCount(0);
  expect(calls).toBe(1);
  await page.evaluate(async () => {
    const {setLocale} = await import("/src/app/i18n.ts");
    setLocale("en");
    const appearance = "/src/app/appearance.ts";
    (await import(appearance)).updateAppearance({theme:"light"});
  });
  await expect(title).toHaveAccessibleName(/Collapse title/);
  await expect(player.getByRole("searchbox")).toHaveValue("Live");
  await player.evaluate(el => el.style.setProperty("--music-full-width", "440px"));
  await player.screenshot({path:testInfo.outputPath("narrow-en.png")});
  expect(await player.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThan(2);
  await player.getByRole("searchbox").clear();
  await expect(player.locator("[data-download-status=error]")).toContainText("Couldn't save");
  await expect(player.locator("[data-track=studio]")).toBeVisible();
});
