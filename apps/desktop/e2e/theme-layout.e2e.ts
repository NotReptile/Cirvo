import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(6));
});

test("dark themes preserve rail controls, wallpaper choice and reduced motion", async ({page}) => {
  await page.setViewportSize({width:800,height:600});
  const rail = page.locator(".ws-rail button.rail-tool");
  await expect(rail).toHaveCount(3);
  for (const button of await rail.all()) {
    const box = await button.boundingBox();
    expect(box?.width).toBe(38);
    expect(box?.height).toBe(38);
  }
  await page.locator("#rail-channels").click();
  await expect(page.locator(".ch-panel")).toBeHidden();
  await page.locator("#rail-channels").click();
  await page.evaluate(() => {
    const qa=(window as any).__CIRVO_QA__, s=qa.state();
    s.modal="settings"; s.settings.tab="appearance"; qa.render();
  });
  await expect(page.locator('input[name="ap-theme"]')).toHaveCount(3);
  await page.getByRole("button", {name: "Все темы"}).click();
  await expect(page.locator('input[name="ap-theme"]')).toHaveCount(22);
  for (const name of ["contour","eclipse","nightfall"]) {
    await page.locator(".theme-"+name).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme",name);
    await expect(page.locator("#ap-remove-wallpaper")).toBeHidden();
    expect(await page.locator(".settings-content-body").evaluate(el=>el.scrollWidth <= el.clientWidth+1)).toBe(true);
  }
  await page.locator("#ap-theme-catalog").click();
  await page.locator("#ap-motion").check();
  expect(await page.locator("#cirvo-wallpaper").evaluate(el=>getComputedStyle(el,"::before").animationPlayState)).toBe("paused");
  await expect(page.locator(".density-sample")).toHaveCount(2);
  await page.locator(".density-compact").click();
  await expect(page.locator("html")).toHaveAttribute("data-density","compact");
  await page.locator('[data-settings-tab="language"]').click();
  await expect(page.locator(".locale-card")).toHaveCount(2);
  await page.locator('select[name=settings-time-format]').selectOption('h12');
  await expect(page.locator(".locale-clock output")).not.toBeEmpty();
});

test("workspace settings use a legible theme surface and welcome is saved from Overview", async ({page}) => {
  let welcomeChannel: string | null = null;
  await page.route("**/api/v1/workspaces/qa-ws/welcome-channel", (route) => {
    welcomeChannel = route.request().postDataJSON().channelId;
    return route.fulfill({json: {id: "qa-ws", welcomeChannelId: welcomeChannel}});
  });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    Object.assign(state.workspaceSettings, {workspaceId: "qa-ws", tab: "overview", draftName: state.workspaces[0].name});
    state.modal = "workspaceSettings";
    qa.render();
  });
  const settings = page.locator(".ws-settings-modal");
  await expect(settings).toBeVisible();
  await expect(settings.locator("nav")).not.toContainText("Канал приветствия");
  const main = await settings.getByRole("heading", {name: "Основное"}).boundingBox();
  const welcome = await settings.getByRole("heading", {name: "Приветствие", exact: true}).boundingBox();
  await expect(settings.locator('label[for="ws-settings-welcome"] .cc-field-label')).toHaveText("Канал приветствия");
  expect(welcome!.y).toBeGreaterThan(main!.y);
  const opacity = await settings.evaluate(element => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.fillStyle = getComputedStyle(element).backgroundColor;
    ctx.fillRect(0,0,1,1);
    return ctx.getImageData(0,0,1,1).data[3] / 255;
  });
  expect(opacity).toBe(1);
  await settings.locator("#ws-settings-welcome").selectOption("qa-chat");
  expect(welcomeChannel).toBeNull();
  await settings.locator("#ws-settings-save").click();
  await expect.poll(() => welcomeChannel).toBe("qa-chat");
  await expect(settings.locator("#ws-settings-welcome")).toHaveValue("qa-chat");
});

test("returning to voice opens the requested room without reading the first text channel", async ({page}) => {
  const unrelated: string[] = [];
  page.on("request", r=>{
    const url = new URL(r.url());
    if (url.pathname.includes("/channels/first-chat/")) unrelated.push(url.pathname);
  });
  await page.route("**/api/v1/workspaces/other/channels",route=>route.fulfill({ json:{items:[
    {workspaceId:"other",id:"first-chat",kind:"text",name:"unread",actions:[]},
    {workspaceId:"other",id:"target-room",kind:"voice",name:"destination",actions:["channel.view","voice.connect"]},
  ]}}));
  const selected = await page.evaluate(async () => {
    const path = "/src/app/ui/loaders.ts";
    const {openWorkspaceChannel} = await import(path);
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    state.workspaces.push({...state.workspaces[0],id:"other",name:"Other"});
    await openWorkspaceChannel("other","target-room");
    return state.selectedChannelId;
  });
  expect(selected).toBe("target-room");
  expect(unrelated).toEqual([]);
});

test("Prism keeps profile hover and both voice join surfaces translucent", async ({page}) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, state = qa.state();
    state.modal = "settings"; state.settings.tab = "appearance"; qa.render();
  });
  await page.getByRole("button", {name: "Все темы"}).click();
  await page.locator(".theme-prism").click();
  await page.locator("#ap-theme-catalog").click();
  await page.locator("#ap-opacity").fill("25");
  await page.locator("#ap-blur").fill("6");
  await page.locator(".settings-close").click();
  const action = page.locator(".user-strip-actions button.ghost").last();
  await action.hover();
  await action.evaluate(async el => {
    getComputedStyle(el).backgroundColor;
    await Promise.all(el.getAnimations().map(anim => anim.finished));
  });
  const rollover = await action.evaluate(el => getComputedStyle(el).backgroundColor);
  for (const profile of [page.locator("#open-self-profile"), page.locator(".member-sidebar-item").first()]) {
    await profile.hover();
    await expect(profile).toHaveCSS("background-color", rollover);
  }
  await page.locator('[data-ch="qa-voice"]').click();
  await page.mouse.move(2, 2);
  const pane = await page.locator(".ch-panel").evaluate(el => getComputedStyle(el).backgroundColor);
  const join = page.locator("#voice-join");
  await expect(page.locator(".voice-hero")).toBeVisible();
  await expect(join).toHaveCSS("background-color", pane);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().voicePeekAll["qa-voice"] = [
      { sessionId: "listening-session", userId: "qa-user-1", username: "qa_user_1", joinedAt: "2026-10-01T00:00:00Z" },
    ];
    qa.render();
  });
  await expect(page.locator(".voice-tile")).toHaveCSS("background-color", pane);
  await expect(page.locator(".content:has(.voice-room)")).toHaveCSS("backdrop-filter", "blur(6px)");
  await expect(join).toHaveCSS("background-color", pane);
  const aligned = await join.evaluate(button => {
    const text = [...button.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
    if (!text) return false;
    const range = document.createRange();
    range.selectNodeContents(text);
    const label = range.getBoundingClientRect();
    const icon = button.querySelector("svg")!.getBoundingClientRect();
    return icon.right <= label.left + 1 && Math.abs((icon.top + icon.bottom - label.top - label.bottom) / 2) < 3;
  });
  expect(aligned).toBe(true);
  await expect(join).toBeEnabled();
});
