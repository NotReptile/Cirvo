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
    const headingStyle = () => dialog.locator(".ws-settings-body h3").first().evaluate(el => {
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
    await dialog.getByLabel("Обычный доступ сервера").check();
    await expect(dialog.locator("[data-audience-role]")).toHaveCount(0);
    expect(await headingStyle()).toEqual(overviewHeading);
    await dialog.getByLabel("Выбранные роли и люди").check();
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
