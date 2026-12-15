import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(8));
});

async function settings(page:Page, tab:string) {
  await page.evaluate(tab=>{
    const qa = (window as any).__CIRVO_QA__, state = qa.state();
    state.modal="settings";
    state.settings.tab=tab;
    qa.render();
  },tab);
}

test("logout confirms the current account, defaults to cancel and keeps the settings tab on dismissal", async ({page}) => {
  await page.evaluate(async () => {
    const src = "/src/app/state.ts";
    const {uiContext} = await import(src);
    const qa = (window as any).__CIRVO_QA__;
    qa.state().me.username = "listener";
    qa.logoutCalls = 0;
    uiContext.httpClient.logout = async () => { qa.logoutCalls++; };
  });
  await settings(page, "voice");
  const logout = page.locator("#settings-logout-btn");
  const dialog = page.getByRole("dialog", { name: "Выйти из аккаунта?" });
  const calls = () => page.evaluate(() => (window as any).__CIRVO_QA__.logoutCalls);
  for (const key of ["Escape", "Enter"]) {
    await logout.click();
    await expect(dialog).toHaveAccessibleDescription("@listener");
    await expect(dialog.getByRole("button", { name: "Отмена" })).toBeFocused();
    await page.keyboard.press(key);
    await expect(dialog).toHaveCount(0);
    await expect(logout).toBeFocused();
    await expect(page.locator("#settings-heading")).toHaveText("Голос и видео");
    expect(await calls()).toBe(0);
  }
  await page.setViewportSize({width: 350, height: 560});
  await logout.click();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await dialog.getByRole("button", { name: "Выйти" }).click();
  await expect.poll(calls).toBe(1);
});

test("scene to dark to light keeps the active radio, the default markers and focus stable", async ({page}) => {
  await page.evaluate(async () => {
    const url = "/src/app/appearance.ts";
    (await import(url)).updateAppearance({theme: "horizon", panelOpacity: 25, glassBlur: 0});
  });
  await settings(page, "appearance");
  const radius = page.locator('[data-style-scale="cornerRadius"]');
  await expect(radius).toHaveAttribute("data-standard","14");
  await radius.press("Home");
  await expect(radius).toHaveValue("4");
  const marker = await radius.evaluate(input => getComputedStyle(input.parentElement!, "::after").left);
  expect(parseFloat(marker)).toBeGreaterThan(0);
  for (const id of ["dark", "light", "dark", "light"]) {
    await page.locator("#ap-theme-" + id).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme",id);
    await expect(page.locator('[name=ap-theme]:checked')).toHaveValue(id);
    await expect(page.locator('#ap-theme-light input')).toHaveValue("light");
  }
  const frame = page.locator(".settings-content-inner").first();
  const samples = await frame.evaluate(async el => {
    const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
    await tick();
    await Promise.all(el.getAnimations().map(anim => anim.finished));
    const values: string[] = [];
    for (const event of ["blur", "focus", "blur", "focus"]) {
      window.dispatchEvent(new Event(event));
      (window as any).__CIRVO_QA__.render();
      await tick();
      await tick();
      const style = getComputedStyle(el);
      values.push([el.isConnected,style.opacity,style.translate,style.visibility].join(" "));
    }
    return [...new Set(values)];
  });
  expect(samples).toEqual(["true 1 none visible"]);
});

test("floating menus and sticky emoji headings use a solid palette colour even at minimum density", async ({page}) => {
  for (const theme of ["horizon","light","sakura","prism"]) {
    await page.evaluate(async theme => {
      const url = "/src/app/appearance.ts";
      (await import(url)).updateAppearance({theme,panelOpacity:25,glassBlur:0,menuOpacity:35});
      (window as any).__CIRVO_QA__.render();
    }, theme);
    const samples = async (selector: string) => {
      const item = page.locator(selector).first();
      await expect(item).toBeVisible();
      return item.evaluate(el => {
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.fillStyle = getComputedStyle(el).backgroundColor;
        ctx.fillRect(0,0,1,1);
        return [...ctx.getImageData(0,0,1,1).data];
      });
    };
    await page.locator(".ch-panel-menu-btn").first().click();
    expect((await samples(".ws-menu"))[3]).toBe(255);
    await page.keyboard.press("Escape");
    await page.locator(".composer-emoji-btn:visible").first().click();
    const picker = await samples("#cirvo-emoji-picker .ep-card");
    expect(picker[3]).toBe(255);
    expect(await samples("#cirvo-emoji-picker .ep-section-title")).toEqual(picker);
    await page.keyboard.press("Escape");
  }
});

test("camera keeps a stationary monitor beside the controls and releases the private track", async ({page}) => {
  await settings(page, "voice");
  await page.locator("#vs-tab-camera").click();
  const panel = page.locator(".camera-monitor");
  const preview = page.locator("#vs-cam-preview");
  const options = page.locator(".camera-options");
  const toggle = page.locator("#vs-test-cam");
  await expect(panel).toBeVisible();
  await expect(preview).toBeHidden();
  await expect(preview).toHaveJSProperty("srcObject",null);
  const box = (await panel.boundingBox())!;
  const left = (await options.boundingBox())!;
  expect(box.x).toBeGreaterThan(left.x + left.width);
  expect(box.width / box.height).toBeCloseTo(16/9,2);
  await toggle.click();
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate((el: HTMLVideoElement) => el.videoWidth)).toBeGreaterThan(0);
  expect(await panel.boundingBox()).toEqual(box);
  const track = await preview.evaluateHandle((el: HTMLVideoElement) => (el.srcObject as MediaStream).getVideoTracks()[0]);
  await toggle.click();
  await expect.poll(() => track.evaluate(t => t.readyState)).toBe("ended");
  await expect(preview).toHaveJSProperty("srcObject",null);
  await expect(panel).toBeVisible();
  await page.setViewportSize({width:800,height:640});
  const slim = (await options.boundingBox())!;
  expect((await panel.boundingBox())!.y).toBeGreaterThan(slim.y + slim.height);
  expect(await panel.evaluate(el => el.closest(".camera-layout")!.scrollWidth <= el.closest(".camera-layout")!.clientWidth)).toBeTruthy();
});

test("color role remains legible over extreme wallpapers and the user strip fits a nine-letter name", async ({page})=>{
  await page.evaluate(()=>{
    const qa = (window as any).__CIRVO_QA__, state = qa.state();
    state.me.displayName = "STARLIGHT";
    state.members.unshift({...state.me,username:"STARLIGHT",role:"owner",userId:state.me.id,online:true});
    qa.render();
  });
  const own = page.locator(".user-strip .user-name");
  for (const width of [800, 900, 1024, 1366, 1440]) {
    await page.setViewportSize({width,height:800});
    await expect(own).toHaveText("STARLIGHT");
    const sizes = await own.evaluate(el => [el.clientWidth,el.scrollWidth]);
    expect(sizes[0], "width="+width).toBeGreaterThanOrEqual(sizes[1]);
    await expect(page.locator(".user-strip-actions button")).toHaveCount(3);
  }
  for (const [theme,bg] of [["prism","#fff"],["sakura","#000"]]) {
    await page.evaluate(async ({theme,bg}) => {
      const {updateAppearance}=await import("/src/app/appearance.ts");
      const {setWallpaper}=await import("/src/app/wallpaper.ts");
      updateAppearance({theme,panelOpacity:25,glassBlur:0,useThemeWallpaper:false});
      const c=document.createElement("canvas");
      c.width=320; c.height=180;
      const ctx=c.getContext("2d")!;
      ctx.fillStyle=bg;
      ctx.fillRect(0,0,c.width,c.height);
      const blob = await new Promise<Blob>(resolve=>c.toBlob(b=>resolve(b!)));
      await setWallpaper(new File([blob],"plain.png",{type:"image/png"}));
    },{theme,bg});
    const root=page.locator("html");
    await expect(root).toHaveAttribute("data-wallpaper-sample",theme==="sakura"?"light":"dark");
    const member=page.locator(".member-sidebar-name[data-role-ink]").filter({hasText:"STARLIGHT"}).first();
    await expect(member).toBeVisible();
    await expect(member).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
    const box = (await member.boundingBox())!;
    for (const role of ["#ff0000","#32379c","#79ffc2"]) {
      const fg=await member.evaluate((el,color)=>{
        el.style.setProperty("--role-ink",color);
        const ctx=document.createElement("canvas").getContext("2d")!;
        ctx.fillStyle=getComputedStyle(el).color;
        ctx.fillRect(0,0,1,1);
        el.style.visibility="hidden";
        return [...ctx.getImageData(0,0,1,1).data];
      },role);
      const png=await page.screenshot({clip:{x:box.x+25,y:box.y+4,width:4,height:4}});
      await member.evaluate(el=>el.style.removeProperty("visibility"));
      const ratio=await page.evaluate(async ({fg,png})=>{
        const img=new Image();
        img.src="data:image/png;base64,"+png;
        await img.decode();
        const ctx=document.createElement("canvas").getContext("2d")!;
        ctx.drawImage(img,0,0);
        const light=(rgb:number[])=>{
          const [r,g,b]=rgb.map(n=>n/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
          return .2126*r+.7152*g+.0722*b+.05;
        };
        const a=light(fg),b=light([...ctx.getImageData(1,1,1,1).data]);
        return Math.max(a,b)/Math.min(a,b);
      },{fg,png:png.toString("base64")});
      await test.info().attach(theme+" "+role,{body:ratio.toFixed(2),contentType:"text/plain"});
      expect(ratio,theme+" "+role).toBeGreaterThanOrEqual(4.5);
    }
    await expect(page.locator(".member-sidebar-item").first()).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
  }
});

test("the wallpaper reuses a single contrast layer while changing palette and window focus", async ({page}) => {
  await page.evaluate(async () => {
    const appearance = "/src/app/appearance.ts", wallpaper = "/src/app/wallpaper.ts";
    (await import(appearance)).updateAppearance({theme:"horizon",panelOpacity:25,glassBlur:0,useThemeWallpaper:false});
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#19202a";
    ctx.fillRect(0,0,320,180);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(272,0,48,180);
    const png = await new Promise<Blob>(r => canvas.toBlob(b => r(b!)));
    await (await import(wallpaper)).setWallpaper(new File([png],"landscape.png",{type:"image/png"}));
  });
  const layer = page.locator("#cirvo-wallpaper .wallpaper-contrast");
  await expect(layer).toHaveCount(1);
  const state = await layer.evaluate(async (canvas: HTMLCanvasElement) => {
    const url = "/src/app/appearance.ts";
    const {updateAppearance} = await import(url);
    const ctx = canvas.getContext("2d")!;
    const read = () => [2,canvas.width-2].map(x => ctx.getImageData(x,2,1,1).data[3]);
    const dark = read();
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    updateAppearance({theme:"light"});
    const light = read();
    updateAppearance({theme:"dark"});
    return {dark,light,back:read(),connected:canvas.isConnected,width:canvas.width};
  });
  expect(state.dark[0]).toBe(0);
  expect(state.dark[1]).toBeGreaterThan(120);
  expect(state.light[0]).toBeGreaterThan(120);
  expect(state.light[1]).toBe(0);
  expect(state.back).toEqual(state.dark);
  expect(state.connected).toBe(true);
  expect(state.width).toBeLessThanOrEqual(160);
  await expect(layer).toHaveCount(1);
});

test("all scene backgrounds load, keyboard back returns to the theme picker and custom looks round-trip", async ({page})=>{
  await settings(page,"appearance");
  const root=page.locator("html");
  await expect(root).toHaveAttribute("data-theme","horizon");
  const catalog=page.locator("#ap-theme-catalog");
  await catalog.click();
  const ids = await page.locator(".scene-grid input").evaluateAll((els:HTMLInputElement[])=>els.map(el=>el.value));
  expect(ids.length).toBeGreaterThanOrEqual(10);
  for (const id of ids) {
    await page.locator(".scene-grid .theme-"+id).click();
    await expect(root).toHaveAttribute("data-theme",id);
    const dimensions=await page.evaluate(async ()=>{
      const image=new Image();
      const css=getComputedStyle(document.getElementById("cirvo-wallpaper")!,"::before").backgroundImage;
      image.src=css.replace(/^url\(["']?|["']?\)$/g,"");
      await image.decode();
      return [image.naturalWidth,image.naturalHeight];
    });
    expect(dimensions[0]).toBeGreaterThanOrEqual(1200);
    expect(dimensions[1]).toBeGreaterThanOrEqual(675);
  }
  await page.keyboard.press("Escape");
  await expect(catalog).toHaveAttribute("aria-expanded","false");
  await expect(catalog).toBeFocused();
  await page.locator(".density-compact").click();
  await expect(page.locator("#ap-messageSize")).toHaveValue("13");
  await page.locator("#ap-messageSize").press("ArrowRight");
  await expect(page.locator("#ap-messageSize")).toHaveValue("14");
  expect(await root.evaluate(el=>el.style.getPropertyValue("--message-size"))).toBe("14px");
  await page.locator("[data-quick-accent]").first().click();
  await expect(page.locator("#ap-accent")).toHaveValue("#7289da");
  await page.locator("#ap-undo").click();
  await expect(page.locator("#ap-accent-reset")).toBeDisabled();
  await page.locator("#ap-save-look").click();
  await page.locator(".dlg-prompt-input").fill("My view");
  await page.locator(".dlg-confirm").click();
  await page.locator("#ap-reset-look").click();
  await expect(root).toHaveAttribute("data-theme","horizon");
  await page.locator("[data-load-look]").filter({hasText:"My view"}).click();
  await expect(root).toHaveAttribute("data-theme",ids.at(-1)!);
  await expect(page.locator("#ap-messageSize")).toHaveValue("14");
  await page.locator("#ap-paste").click();
  await page.locator(".dlg-prompt-input").fill('{"version":1,"style":{"theme":"storm","density":"cozy","tint":"red"}}');
  await expect(page.locator(".dlg-confirm")).toBeDisabled();
  await expect(page.locator(".dlg-error")).toBeVisible();
  await page.locator(".dlg-prompt-input").fill('{"version":1,"style":{"theme":"storm","density":"cozy","tint":"#373365"}}');
  await page.locator(".dlg-confirm").click();
  await expect(root).toHaveAttribute("data-theme","storm");
  await page.locator("[data-delete-look]").first().click();
  await page.locator(".dlg-confirm").click();
  await expect(page.locator("[data-load-look]")).toHaveCount(0);
});

test("panel overrides, wallpaper choice, favorites and the server look survive a reload", async ({page})=>{
  await settings(page,"appearance");
  await page.locator("#ap-opacity").press("End");
  await page.locator(".style-layers>summary").click();
  await expect(page.locator("#ap-chatOpacity")).toHaveValue("100");
  await page.locator("#ap-navOpacity").press("Home");
  await page.locator("#ap-borderWidth").press("End");
  await expect(page.locator("html")).toHaveCSS("--chat-opacity","1");
  await expect(page.locator("html")).toHaveCSS("--nav-opacity","0.25");
  await expect(page.locator("html")).toHaveCSS("--panel-border","3px");
  const save = async (name:string) => {
    await page.locator("#ap-save-look").click();
    await page.locator(".dlg-prompt-input").fill(name);
    await page.locator(".dlg-confirm").click();
  };
  await save("Morning");
  await page.locator("#ap-theme-catalog").click();
  await page.locator(".scene-grid .theme-storm").click();
  await page.keyboard.press("Escape");
  await save("After dark");
  await page.locator("[data-favorite-look='1']").click();
  await expect(page.locator("[data-load-look]").first()).toHaveText("After dark");
  await page.locator("[data-load-look='0']").click();
  await expect(page.locator("html")).not.toHaveAttribute("data-use-theme-wallpaper","");
  await page.locator("[data-load-look='1']").click();
  await expect(page.locator("html")).toHaveAttribute("data-use-theme-wallpaper","");
  await page.locator("#ap-clock").check();
  await expect(page.locator("#ap-nightTime")).toHaveValue("20:00");
  await page.locator("#ap-dayTime").fill("07:30");
  await expect(page.locator("#ap-dayTime")).toHaveValue("07:30");
  await page.locator("#ap-clock").uncheck();
  await page.locator("[data-load-look='0']").click();
  await page.locator("#ap-server-look").check();
  await page.locator("[data-load-look='1']").click();
  await page.reload();
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(8));
  await settings(page,"appearance");
  await expect(page.locator("html")).toHaveAttribute("data-theme","storm");
  await expect(page.locator("[data-load-look]").first()).toHaveText("After dark");
  await expect(page.locator("#ap-server-look")).toBeChecked();
  await expect(page.locator("#ap-clock")).toHaveCount(0);
  await page.locator("#ap-server-look").uncheck();
  await expect(page.locator("html")).toHaveAttribute("data-theme","horizon");
  await expect(page.locator("#ap-clock")).not.toBeChecked();
});

test("shortcut reset and re-enable ask before replacing another binding and preserve focus", async ({page})=>{
  await page.setViewportSize({width:580,height:640});
  await settings(page,"hotkeys");
  const mute = page.locator("[data-hotkey-capture=toggle-mute]");
  const camera = page.locator("[data-hotkey-capture=toggle-camera]");
  const reset = page.locator("[data-hotkey-reset=toggle-mute]");
  const toggle = page.locator("[data-hotkey-toggle=toggle-mute]");
  const dialog = page.locator(".dlg-confirm");
  await expect(reset).toBeDisabled();
  await mute.click();
  await page.keyboard.press("Control+Shift+Y");
  await expect(mute).toBeFocused();
  await expect(mute).toHaveText("Ctrl+Shift+Y");
  await camera.click();
  await page.keyboard.press("Control+Shift+M");
  await expect(camera).toHaveText("Ctrl+Shift+M");
  await reset.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(mute).toHaveText("Ctrl+Shift+Y");
  await expect(camera).toHaveText("Ctrl+Shift+M");
  await reset.click();
  await dialog.click();
  await expect(mute).toBeFocused();
  await expect(mute).toHaveText("Ctrl+Shift+M");
  await expect(camera).not.toHaveText("Ctrl+Shift+M");
  await toggle.press("Space");
  await expect(toggle).not.toBeChecked();
  await camera.click();
  await page.keyboard.press("Control+Shift+M");
  await toggle.press("Space");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(toggle).not.toBeChecked();
  await expect(camera).toHaveText("Ctrl+Shift+M");
  await expect(page.locator(".hotkeys-row.has-conflict")).toHaveCount(0);
  expect(await page.locator(".hotkeys-row").evaluateAll(rows=>rows.every(r=>r.scrollWidth<=r.clientWidth+1))).toBe(true);
});

test("the session action explicitly keeps the current device signed in", async ({page})=>{
  let calls = 0;
  await page.route("**/api/v1/users/me/sessions", route=>route.fulfill({ json:{items:[true,false].map(current=>({
    id: current ? "current":"other", deviceLabel:current?"Current":"Other", userAgent:"", current,
    createdAt:"2026-10-10T12:23:00Z", lastSeenAt:"2026-10-10T12:25:00Z",
  }))} }));
  await page.route("**/api/v1/auth/logout-all", async route=>{calls++; await route.fulfill({json:{revoked:1}});});
  await settings(page,"account");
  const end = page.locator("#privacy-logout-all");
  await expect(end).toHaveText("Выйти на других устройствах");
  await expect(page.locator(".sessions-item")).toHaveCount(2);
  await end.click();
  await page.keyboard.press("Escape");
  await expect(page.locator(".sessions-item")).toHaveCount(2);
  expect(calls).toBe(0);
  await end.click();
  await page.locator(".dlg-confirm").click();
  await expect(end).toHaveCount(0);
  await expect(page.locator(".sessions-item.current")).toHaveCount(1);
  expect(calls).toBe(1);
});

test("voice pages stop local microphone playback on navigation and keep settings shortcuts scoped", async ({page})=>{
  await settings(page,"voice");
  await page.evaluate(()=>{
    const original=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    (window as any).micStreams=[];
    navigator.mediaDevices.getUserMedia=async constraints=>{
      const stream=await original(constraints);
      if (constraints?.audio) (window as any).micStreams.push(stream);
      return stream;
    };
  });
  await page.locator("#vs-test-mic").click();
  await expect(page.locator("#vs-test-meter")).toBeVisible();
  await page.locator("#vs-tab-audio").press("ArrowRight");
  await expect(page.locator("#vs-tab-camera")).toBeFocused();
  await expect(page.locator("#vs-test-mic")).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>(window as any).micStreams.length > 0 &&
    (window as any).micStreams.every((stream:MediaStream)=>!stream.active))).toBe(true);
  await page.locator("#vs-tab-camera").press("ArrowRight");
  await expect(page.locator("#vs-auto-watch")).not.toBeChecked();
  await expect(page.locator("#vs-ss-stats")).toHaveCount(0);
  await page.locator("#vs-tab-share").press("ArrowRight");
  await expect(page.locator("#vs-ss-stats")).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(page.locator("#settings-search")).toBeFocused();
});

test("appearance actions stay opaque on a personal wallpaper in light and dark modes", async ({page}) => {
  await page.evaluate(async () => {
    const wallpaper = "/src/app/wallpaper.ts";
    const image = await (await fetch("/src/scenes/horizon-tile.webp")).blob();
    await (await import(wallpaper)).setWallpaper(new File([image],"horizon.webp",{type:"image/webp"}));
  });
  for (const theme of ["dark","light"]) {
    await page.evaluate(async theme => {
      const path = "/src/app/appearance.ts";
      (await import(path)).updateAppearance({theme,useThemeWallpaper:false,panelOpacity:25,menuOpacity:35});
    }, theme);
    await settings(page,"appearance");
    const actions = page.locator(".wallpaper-controls :is(.wallpaper-pick,button), .look-actions button");
    await expect(actions).toHaveCount(7);
    await expect.poll(() => actions.evaluateAll(nodes => nodes.map(node => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.fillStyle = getComputedStyle(node).backgroundColor;
      ctx.fillRect(0,0,1,1);
      return node.clientHeight > 0 && ctx.getImageData(0,0,1,1).data[3] === 255;
    }).every(Boolean))).toBe(true);
  }
});
