import { expect, test } from "@playwright/test";

test.beforeEach(async ({page}) => {
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**",route => route.fulfill({json:{items:[]}}));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(4));
});

test("a chosen GIF banner appears from local bytes before the media endpoint responds",async ({page})=>{
  const id = "qa-banner";
  let uploaded = false;
  await page.route("**/api/v1/uploads",route => {
    uploaded = true;
    return route.fulfill({json:{id}});
  });
  await page.route("**/api/v1/users/me/banner",route=>route.fulfill({json:{bannerMediaId:id}}));
  await page.route("**/api/v1/media/qa-banner",route=>route.abort());
  await page.locator("#open-profile").click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#profile-banner-upload").click();
  await (await chooser).setFiles({
    name:"scene.gif",mimeType:"image/gif",buffer:Buffer.from("R0lGODlhDAAIAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAADAAIAAAIEgABCBxIsKDBgwgTKlzIsGHBgAAh+QQBDAABACwAAAAADAAIAIEAAP8AAAAAAAAAAAAIEgABCBxIsKDBgwgTKlzIsGHBgAA7","base64")
  });
  await expect(page.locator('#profile-editor-preview [data-profile-local="banner"]')).toBeVisible();
  expect(uploaded).toBe(false);
  await page.locator("#profile-save").click();
  const banner = page.locator('#profile-editor-preview [data-banner-media="qa-banner"]');
  await banner.scrollIntoViewIfNeeded();
  await expect(banner).toHaveCSS("background-image",/blob:/);
  // Smart motion starts on the still, then the visibility observer enables playback.
  await expect.poll(() => banner.evaluate(async el=>{
    const url = getComputedStyle(el).backgroundImage.match(/url\("(.*)"\)/)![1];
    const blob = await (await fetch(url)).blob();
    const decoder = new ImageDecoder({data: await blob.arrayBuffer(), type:blob.type});
    try {await decoder.tracks.ready;return decoder.tracks.selectedTrack!.frameCount;}
    finally {decoder.close();}
  })).toBe(2);
});

test("the flags category uses bundled country images and inserts Unicode",async ({page})=>{
  await page.locator("#composer-emoji").click();
  const picker=page.getByRole("dialog",{name:"Выбор эмодзи"});
  await picker.getByRole("button",{name:"Флаги",exact:true}).click();
  const flags=picker.locator(".ep-body .fi");
  expect(await flags.count()).toBeGreaterThan(240);
  const flag=picker.locator('.ep-emoji[data-emoji="🇯🇵"]');
  await expect(flag.locator(".fi-jp")).toHaveCSS("background-image",/url\(/);
  await flag.click();
  await expect(page.locator('#send-form textarea[name="body"]')).toHaveValue(/🇯🇵/);
});

test("emoji labels, country names and search follow the selected language", async ({page}) => {
  for (const [locale, pickerName, query, label, country, flagLabel] of [
    ["en", "Emoji picker", "smile", "smile grin happy", "Japan", "Japan · JP"],
    ["ru", "Выбор эмодзи", "улыбка", "улыбка смех", "Япония", "Япония · JP"],
  ]) {
    await page.locator("#open-profile").click();
    await page.locator('[data-settings-tab="language"]').click();
    await page.locator("#settings-locale").selectOption(locale);
    await page.locator(".settings-close").click();
    await page.locator("#composer-emoji").click();
    const picker = page.getByRole("dialog", {name: pickerName});
    const search = picker.getByRole("searchbox");
    await search.fill(query);
    await expect(picker.getByRole("button", {name: label, exact: true})).toBeVisible();
    await search.fill(country);
    await expect(picker.getByRole("button", {name: flagLabel, exact: true})).toBeVisible();
    await search.press("Escape");
  }
});

test("the large online badge paints above a framed GIF in both profile views", async ({page}) => {
  const gif = Buffer.from("47494638396101000100800000ff00000000ff21ff0b4e45545343415045322e30030100000021f904000a0000002c000000000100010000020244010021f904000a0000002c00000000010001000002024c01003b", "hex");
  await page.route("**/api/v1/media/profile-motion", r => r.fulfill({ contentType:"image/gif", body:gif }));
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    Object.assign(qa.state().me, {avatarMediaId:"profile-motion", avatarDecoration:"horizon", presenceMode:"online"});
    qa.render();
  });
  for (const [trigger,view] of [["#open-self-profile",".self-profile"],["[data-self-profile-edit]","#profile-editor-preview"]]) {
    await page.locator(trigger).click();
    const card = page.locator(view);
    await expect(card.locator(".avatar-deco-horizon .avatar-img")).toBeVisible();
    const dot = card.locator(".user-profile-dot.presence-online");
    await expect(dot).toBeVisible();
    // Hit-test inside the badge where the circular image also covers it.
    const top = await dot.evaluate(el => {
      const box = el.getBoundingClientRect();
      el.style.pointerEvents = "auto";
      const hit = document.elementFromPoint(box.x + box.width * .3, box.y + box.height * .3);
      el.style.removeProperty("pointer-events");
      return hit === el;
    });
    expect(top).toBe(true);
  }
});
