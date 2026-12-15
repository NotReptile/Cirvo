import { expect, test } from "@playwright/test";

test.beforeEach(async ({page}) => {
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", r => r.fulfill({json:{items:[]}}));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(4));
});

for (const width of [620,1280]) {
  test(`settings keep their bounds across tabs and loading at ${width}px`,async ({page}) => {
    await page.setViewportSize({width,height:800});
    let release!: () => void;
    const gate = new Promise<void>(r => {release=r;});
    await page.route("**/channels/qa-chat/audience",async r => {
      await gate;
      await r.fulfill({json:{restricted:true,roles:[],members:[],availableRoles:["member"],legacy:false}});
    });
    await page.locator('[data-ch-settings="qa-chat"]').click({force:true});
    const dialog = page.locator(".channel-settings-modal");
    const headingStyle = () => dialog.locator(".management-identity .community-title-name").evaluate(el => {
      const css = getComputedStyle(el);
      return [css.fontSize,css.fontWeight,css.color,css.letterSpacing,css.textTransform,el.getBoundingClientRect().top];
    });
    const initial = await dialog.boundingBox();
    const overviewHeading = await headingStyle();
    await page.locator('[data-cs-tab="permissions"]').click();
    await expect(dialog.getByText("Загрузка…")).toBeVisible();
    expect(await dialog.boundingBox()).toEqual(initial);
    release();
    await expect(dialog.locator("[data-audience-role]")).toBeVisible();
    expect(await headingStyle()).toEqual(overviewHeading);
    const roles = dialog.getByRole("group", {name: "Роли"});
    const people = dialog.getByRole("group", {name: "Участники"});
    const a = await roles.boundingBox(), b = await people.boundingBox();
    expect(a!.y + a!.height).toBeLessThan(b!.y);
    expect(Math.abs(a!.width - b!.width)).toBeLessThan(2);
    await dialog.getByLabel("Весь сервер").check();
    await expect(dialog.locator("[data-audience-role]")).toHaveCount(0);
    expect(await headingStyle()).toEqual(overviewHeading);
    await dialog.getByLabel("По списку").check();
    await expect(dialog.getByRole("group",{name:"Участники"})).toBeVisible();
    expect(await dialog.boundingBox()).toEqual(initial);
    await page.locator('[data-cs-tab="invites"]').click();
    expect(await headingStyle()).toEqual(overviewHeading);
    expect(await dialog.boundingBox()).toEqual(initial);
    await page.evaluate(()=>{const qa=(window as any).__CIRVO_QA__;qa.state().modal="admin";qa.render();});
    const admin=page.locator(".admin-modal");
    const adminInitial=await admin.boundingBox();
    for (const tab of ["users","metrics","settings"]) {
      await page.locator(`[data-admin-tab="${tab}"]`).click();
      expect(await admin.boundingBox()).toEqual(adminInitial);
    }
  });
}
test("a saved custom channel color resets through the visible picker",async ({page})=>{
  const channel=await page.evaluate(()=>{const qa=(window as any).__CIRVO_QA__; const ch=qa.state().channels.find((c:any)=>c.id==="qa-chat");ch.nameColor="#ff0000";qa.render();return ch;});
  let patch: unknown;
  await page.route("**/channels/qa-chat",r=>{patch=r.request().postDataJSON();return r.fulfill({json:{...channel,nameColor:""}});});
  await page.locator('[data-ch-settings="qa-chat"]').click();
  await page.locator("#cs-color-reset").click();
  await expect(page.locator("#cs-color")).toHaveValue("#8e9297");
  await expect(page.locator("#cs-color").locator("..").locator("button")).toHaveText("#8E9297");
  await page.locator("#cs-overview-save").click();
  await expect.poll(()=>patch).toEqual({nameColor:""});
  await expect(page.locator('[data-ch="qa-chat"] .channel-name')).not.toHaveAttribute("style",/channel-tint/);
});

test("access search, selection and a redraw keep the rows and empty state consistent", async ({page}) => {
  await page.route("**/channels/qa-chat/audience", r => r.fulfill({ json: {
    restricted: true, roles: ["member"], members: [], availableRoles: ["member"], legacy: false,
  } }));
  await page.locator('[data-ch-settings="qa-chat"]').click({ force: true });
  await page.locator('[data-cs-tab="permissions"]').click();
  const panel = page.locator(".channel-members");
  const field = panel.getByRole("searchbox");
  const empty = panel.locator(".community-empty");
  const order = () => panel.locator("[data-audience-member]").evaluateAll(rows => rows.map(e => e.getAttribute("data-audience-member")));
  await expect(field).toBeVisible();
  await expect(empty).toBeHidden();
  const before = await order();
  await field.fill("@absent_person");
  await expect(empty).toBeVisible();
  await expect(panel.getByRole("checkbox")).toHaveCount(0);
  await field.fill("@qa_user_2");
  await expect(empty).toBeHidden();
  await expect(panel.getByRole("checkbox")).toHaveCount(1);
  await panel.getByRole("checkbox").check();
  await field.clear();
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  await expect(panel.locator('[data-audience-member="qa-user-2"]')).toBeChecked();
  await expect(empty).toBeHidden();
  expect(await order()).toEqual(before);
  const offsets = await panel.locator(".audience-choice").evaluateAll(rows => rows.map(row =>
    row.getBoundingClientRect().right - row.querySelector("input")!.getBoundingClientRect().right));
  expect(Math.max(...offsets)).toBeLessThan(14);
});

test("channel deletion requires the current name on both entry points and forgets a cancelled draft", async ({page}) => {
  const name = await page.evaluate(() => (window as any).__CIRVO_QA__.state().channels.find((c: any) => c.id === "qa-chat").name);
  let deletes = 0;
  await page.route("**/channels/qa-chat", route => {
    if (route.request().method() === "DELETE") deletes++;
    return route.fulfill({status: 204});
  });
  const row = page.locator('[data-ch="qa-chat"]');
  const dialog = page.locator(".channel-settings-modal");
  const input = dialog.locator("#cs-delete-input");
  const submit = dialog.locator("#cs-delete-btn");
  const fromMenu = async () => {
    await row.click({button: "right"});
    await page.locator('[data-channel-action="delete"]').click();
    await expect(input).toHaveValue("");
    await expect(submit).toBeDisabled();
  };
  await fromMenu();
  await input.fill(name + " wrong");
  await expect(submit).toBeDisabled();
  await input.fill(name);
  await expect(submit).toBeEnabled();
  await dialog.locator("[data-cancel-removal]").click();
  await expect(dialog).toHaveCount(0);
  await page.locator('[data-ch-settings="qa-chat"]').click({force: true});
  await dialog.locator('[data-cs-tab="delete"]').click();
  await expect(input).toHaveValue("");
  await input.fill(name);
  await dialog.locator('[data-cs-tab="overview"]').click();
  await dialog.locator('[data-cs-tab="delete"]').click();
  await expect(submit).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(deletes).toBe(0);
  await fromMenu();
  await input.fill(name);
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect(deletes).toBe(1);
});

test("the channel palette previews a color locally and restores the original on discard", async ({page}) => {
  await page.locator('[data-ch-settings="qa-chat"]').click({force: true});
  const field = page.locator("#cs-color");
  const initial = await field.inputValue();
  const swatch = page.locator("[data-channel-color]").nth(2);
  const hex = await swatch.getAttribute("data-channel-color");
  await swatch.click();
  await expect(swatch).toHaveAttribute("aria-pressed", "true");
  await expect(field).toHaveValue(hex!);
  await expect(page.locator("#cs-name-preview")).toHaveCSS("color", await page.evaluate(c => {
    const preview = document.createElement("span");
    preview.style.color = c!;
    return preview.style.color;
  }, hex));
  await page.locator('[data-reset-changes="cs-overview-save"]').click();
  await expect(field).toHaveValue(initial);
  await expect(swatch).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#cs-overview-save")).toBeHidden();
});
