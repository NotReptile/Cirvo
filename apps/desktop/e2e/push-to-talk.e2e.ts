import { expect, test, type Page } from "@playwright/test";

// Fake the Tauri boundary only. The actual dispatcher, session subscriptions,
// settings, call managers and MediaStreamTrack.enabled gates run in the page.
async function conversation(page: Page, desktop: boolean, enabled = true) {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [], actions: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.addInitScript(({ desktop, enabled }) => {
    localStorage.setItem("cirvo:voice-settings", JSON.stringify({ pushToTalk: enabled, pttReleaseDelay: 0 }));
    if (!desktop) return;
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
    const native = (window as any).nativePtt = {
      configs: [] as any[], registered: [] as string[], fail: false,
      plugins: [] as any[], unregistered: [] as string[],
    };
    (window as any).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => 1,
      invoke: async (method: string, args: any) => {
        if (method === "configure_voice_keys") {
          const target = args.bindings["push-to-talk"];
          native.configs.push({ ...args, code:target?.code ?? null, active:!!target?.active });
          return native.fail ? [] : Object.keys(args.bindings);
        }
        if (method === "plugin:global-shortcut|register") {
          native.plugins.push(args);
          native.registered.push(...args.shortcuts);
        }
        if (method === "plugin:global-shortcut|unregister") native.unregistered.push(...args.shortcuts);
        if (method === "system_idle_ms") return 0;
        return null;
      },
    };
  }, { desktop, enabled });
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(3);
    const { uiContext: ui } = await import("/src/app/state.ts");
    const keys = await import("/src/app/hotkeys.ts");
    const { updateVoiceSettings } = await import("/src/call/voiceSettings.ts");
    const { applyPttModeToActiveSessions, setMicTestIsolation, toggleDeafen } = await import("/src/app/ui/loaders.ts");
    const { syncGlobalShortcuts } = await import("/src/app/tauriHotkeys.ts");
    const tracks = [ui.voiceMgr, ui.callMgr].map(manager => {
      const mic = new AudioContext().createMediaStreamDestination().stream.getAudioTracks()[0];
      const share = mic.clone();
      manager.localStream = new MediaStream([mic, share]);
      manager.share.audio = share;
      manager.applyAudioEnabled();
      return [mic, share];
    }).flat();
    (window as any).ptt = {
      tracks: () => tracks.map(track => track.enabled),
      join: (session = "me") => ui.voiceMgr.update({ state: "active", channelId: "qa-voice", selfSessionId: session }),
      leave: () => ui.voiceMgr.update({ state: "idle", channelId: null, selfSessionId: null }),
      call: () => ui.callMgr.update({ state: "active", callId: "my-call" }),
      end: () => ui.callMgr.update({ state: "idle", callId: null }),
      toggleDeafen, setMicTestIsolation,
      mute: (muted: boolean) => ui.voiceMgr.setMute(muted),
      setMode: (pushToTalk: boolean, pttReleaseDelay = 0) => {
        updateVoiceSettings({ pushToTalk, pttReleaseDelay });
        applyPttModeToActiveSessions();
      },
      rebind: (code: string, ctrl = false) => keys.setBindingChord("push-to-talk", { code, ctrl, shift:false, alt:false, meta:false }),
      changeMode: (enabled: boolean) => keys.setBindingEnabled("push-to-talk", enabled),
      settings: (tab: string) => { qa.state().modal = "settings"; qa.state().settings.tab = tab; qa.render(); },
      ready: () => syncGlobalShortcuts(keys.getBinding),
      emit: (pressed: boolean, index = -1, action = "push-to-talk") =>
        (window as any).nativePtt.configs.at(index).changes.onmessage({ action, pressed }),
    };
    await (window as any).ptt.ready();
  });
}

const idle = [false, true, false, true];
const voiceOpen = [true, true, false, true];
const callOpen = [false, true, true, true];
const current = (page: Page) => page.evaluate(() => (window as any).ptt.tracks());

const scope = (page: Page, id: string, value: string) =>
  page.locator(`[data-hotkey-scope="${id}"][data-scope="${value}"]`);
const joinWithSettings = (page: Page) => page.evaluate(async () => {
  const p = (window as any).ptt;
  p.join();
  await p.ready();
  p.settings("hotkeys");
});

test("voice shortcuts keep their own scope across rebind and reload; local PTT stops immediately on blur", async ({page}) => {
  await conversation(page, true);
  await joinWithSettings(page);
  await expect(page.locator(".hotkeys-scope")).toHaveCount(6);
  const local = scope(page,"push-to-talk","app");
  const global = scope(page,"push-to-talk","global");
  await expect(local).toHaveText("В Cirvo");
  await expect(global).toHaveText("Везде");
  await expect(global).toHaveAttribute("data-tooltip",/в других приложениях/);
  expect(await feed(page,true)).toEqual(voiceOpen);
  await local.click();
  await page.evaluate(() => (window as any).ptt.ready());
  await expect(local).toHaveAttribute("aria-pressed","true");
  await expect(local).toBeFocused();
  await expect(scope(page,"toggle-mute","global")).toHaveAttribute("aria-pressed","true");
  expect(await current(page)).toEqual(idle);
  expect(await feed(page,true,-2)).toEqual(idle);
  await page.evaluate(() => (window as any).ptt.setMode(true,2000));
  await page.keyboard.down("Backquote");
  expect(await current(page)).toEqual(voiceOpen);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  expect(await current(page)).toEqual(idle);
  await page.keyboard.up("Backquote");
  await page.locator("[data-hotkey-capture=push-to-talk]").click();
  await page.keyboard.press("v");
  await expect(page.locator("[data-hotkey-capture=push-to-talk]")).toHaveText("V");
  await expect(local).toHaveAttribute("aria-pressed","true");
  await page.reload();
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(3);
    const keys = await import("/src/app/hotkeys.ts");
    await (await import("/src/app/tauriHotkeys.ts")).syncGlobalShortcuts(keys.getBinding);
    qa.state().modal = "settings"; qa.state().settings.tab = "hotkeys"; qa.render();
  });
  await expect(local).toHaveAttribute("aria-pressed","true");
  await expect(page.locator("[data-hotkey-capture=push-to-talk]")).toHaveText("V");
  await page.locator("[data-hotkey-reset=push-to-talk]").click();
  await expect(global).toHaveAttribute("aria-pressed","true");
  await expect(page.locator("[data-hotkey-capture=push-to-talk]")).toHaveText("Ё / ~");
});

test("global single tap is opt-in, ignores text entry, fires once and stops on scope change", async ({page}) => {
  await conversation(page,true,false);
  await joinWithSettings(page);
  await page.locator("[data-hotkey-capture=toggle-mute]").click();
  await page.keyboard.press("v");
  await expect(scope(page,"toggle-mute","app")).toHaveAttribute("aria-pressed","true");
  await scope(page,"toggle-mute","global").click();
  await page.evaluate(() => (window as any).ptt.ready());
  const last = await page.evaluate(() => {
    const n = (window as any).nativePtt;
    return { spec:n.configs.at(-1).bindings["toggle-mute"], plugin:n.registered, removed:n.unregistered };
  });
  expect(last.spec).toEqual({code:"KeyV",active:true});
  expect(last.plugin).not.toContain("V");
  expect(last.removed).toContain("Ctrl+Shift+M");
  await page.evaluate(() => {
    const input = document.createElement("textarea");
    document.body.append(input); input.focus();
    (window as any).ptt.emit(true,-1,"toggle-mute");
    input.remove();
  });
  expect((await current(page))[0]).toBe(true);
  await page.keyboard.press("v");
  expect((await current(page))[0]).toBe(true);
  await page.evaluate(() => (window as any).ptt.emit(true,-1,"toggle-mute"));
  expect((await current(page))[0]).toBe(false);
  await scope(page,"toggle-mute","app").click();
  await page.evaluate(async () => {
    const p = (window as any).ptt;
    await p.ready();
    p.emit(true,-2,"toggle-mute");
  });
  expect((await current(page))[0]).toBe(false);
  await page.keyboard.press("v");
  expect((await current(page))[0]).toBe(true);
});

test("changing a PTT chord to local ignores queued OS events and releases the registration", async ({page}) => {
  await conversation(page,true);
  await joinWithSettings(page);
  await page.evaluate(async () => {
    const p = (window as any).ptt;
    p.rebind("KeyY",true);
    await p.ready();
    (window as any).nativePtt.plugins.find((x:any) => x.shortcuts[0] === "Ctrl+Y").handler.onmessage({state:"Pressed"});
  });
  expect(await current(page)).toEqual(voiceOpen);
  await scope(page,"push-to-talk","app").click();
  await page.evaluate(async () => {
    const n = (window as any).nativePtt;
    await (window as any).ptt.ready();
    n.plugins.find((x:any) => x.shortcuts[0] === "Ctrl+Y").handler.onmessage({state:"Pressed"});
  });
  expect(await current(page)).toEqual(idle);
  expect(await page.evaluate(() => (window as any).nativePtt.unregistered)).toContain("Ctrl+Y");
  await page.keyboard.down("Control");
  await page.keyboard.down("y");
  expect(await current(page)).toEqual(voiceOpen);
  await scope(page,"push-to-talk","global").click();
  await page.keyboard.up("y");
  await page.keyboard.up("Control");
  await page.evaluate(() => (window as any).ptt.ready());
  expect(await current(page)).toEqual(idle);
  await page.evaluate(() => {
    (window as any).nativePtt.plugins.at(-1).handler.onmessage({state:"Pressed"});
  });
  expect(await current(page)).toEqual(voiceOpen);
  await page.evaluate(() => {
    (window as any).nativePtt.plugins.at(-1).handler.onmessage({state:"Released"});
  });
  expect(await current(page)).toEqual(idle);
});

const feed = (page: Page, down: boolean, index = -1) => page.evaluate(([v, i]) => {
  const p = (window as any).ptt;
  p.emit(v, i);
  return p.tracks();
}, [down, index]);

test("Windows PTT uses a single unreserved key, closes on release in the background and follows each session", async ({ page }) => {
  await conversation(page, true);
  expect(await current(page)).toEqual(idle);
  await page.evaluate(() => (window as any).ptt.settings("hotkeys"));
  await expect(page.locator('[data-hotkey-scope="push-to-talk"][data-scope=global]')).toHaveAttribute("aria-pressed","true");
  await expect(page.locator(".settings-hint-warn")).toHaveCount(0);
  await expect(page.locator("[data-hotkey-capture=push-to-talk]")).toHaveText("Ё / ~");
  const config = () => page.evaluate(() => {
    const n = (window as any).nativePtt;
    return { code: n.configs.at(-1).code, active: n.configs.at(-1).active,
      reserved: n.registered, count: n.configs.length };
  });
  const start = await config();
  expect(start).toMatchObject({ active: false, code: "Backquote" });
  expect(start.reserved).not.toContain("`");
  expect(start.reserved).toContain("Ctrl+Shift+M");
  await page.evaluate(async () => { const p = (window as any).ptt; p.join(); await p.ready(); });
  expect(await config()).toMatchObject({ active: true, code: "Backquote" });
  expect(await feed(page, true)).toEqual(voiceOpen);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  expect(await current(page)).toEqual(voiceOpen);
  expect(await feed(page, false)).toEqual(idle);
  await page.keyboard.down("Backquote");
  expect(await current(page)).toEqual(idle); // no duplicate DOM fallback
  await page.keyboard.up("Backquote");
  expect(await feed(page, true)).toEqual(voiceOpen);
  await page.evaluate(async () => { const p = (window as any).ptt; p.rebind("KeyV"); await p.ready(); });
  expect(await config()).toMatchObject({ active: true, code: "KeyV" });
  expect((await config()).reserved).not.toContain("V");
  expect(await feed(page, true, -2)).toEqual(idle);
  expect(await feed(page, true)).toEqual(voiceOpen);
  await page.evaluate(async () => { const p = (window as any).ptt; p.leave(); await p.ready(); });
  expect((await config()).active).toBe(false);
  expect(await feed(page, true, -2)).toEqual(idle);
  await page.evaluate(async () => { const p = (window as any).ptt; p.call(); await p.ready(); });
  expect(await feed(page, true)).toEqual(callOpen);
  expect(await feed(page, false)).toEqual(idle);
  await page.evaluate(async () => { const p = (window as any).ptt; p.end(); await p.ready(); });
  expect((await config()).active).toBe(false);
});

test("rebind, mute, isolation and turning PTT off cancel held keys and delayed releases", async ({ page }) => {
  await conversation(page, true);
  const gates = await page.evaluate(async () => {
    const p = (window as any).ptt;
    p.join();
    await p.ready();
    const results: boolean[][] = [];
    for (const toggle of [p.mute, p.toggleDeafen, p.setMicTestIsolation, (off: boolean) => p.changeMode(!off)]) {
      p.emit(true);
      results.push(p.tracks());
      toggle(true);
      await p.ready();
      p.emit(true, -2);
      results.push(p.tracks());
      toggle(false);
      await p.ready();
      results.push(p.tracks());
    }
    p.setMode(true, 60);
    p.emit(true);
    p.emit(false);
    results.push(p.tracks());
    p.setMode(false);
    await p.ready();
    return results;
  });
  for (let i=0; i<4; i++) {
    expect(gates[i*3]).toEqual(voiceOpen);
    expect(gates[i*3+1][0]).toBe(false);
    expect(gates[i*3+2]).toEqual(idle);
  }
  expect(gates.at(-1)).toEqual(voiceOpen);
  await page.waitForTimeout(100);
  expect(await feed(page, false, -2)).toEqual([true, true, true, true]);
  expect(await page.evaluate(() => (window as any).nativePtt.configs.at(-1).active)).toBe(false);
});

test("the noise modes describe different stages and the PTT link shows the current key", async ({page},info) => {
  await conversation(page,true);
  await page.evaluate(() => {
    const p = (window as any).ptt;
    p.rebind("KeyY");
    p.settings("voice");
  });
  const options = page.locator(".vs-denoiser-list");
  await expect(options.locator(".vs-denoiser-option-label")).toHaveText([
    "Выключено", "Стандартный", "Cirvo Clear", "Cirvo Focus", "Cirvo Max",
  ]);
  const focus = options.locator('label:has([value="cirvo"])');
  await expect(focus.locator("input")).toBeChecked();
  await expect(options.locator(".vs-denoiser-recommended")).toHaveText("Рекомендуемый");
  await expect(focus.locator(".vs-denoiser-recommended")).toBeVisible();
  await expect(page.locator("#vs-denoiser-intensity")).toBeVisible();
  await expect(options).toContainText("Клавиши и мышь");
  await expect(options).not.toContainText(/GTCRN|RNNoise|100%/);
  await options.screenshot({path:info.outputPath("mic-modes.png")});
  await options.locator('input[value="cirvo"]').press("ArrowRight");
  await expect(options.locator('input[value="cirvo-aggressive"]')).toBeChecked();
  await expect(focus.locator(".vs-denoiser-recommended")).toBeVisible();
  await expect(options).toContainText("Шумная комната");
  await expect(page.locator("#vs-denoiser-intensity")).toBeHidden();
  await expect(page.locator("#vs-panel")).toContainText("тихая речь");
  const link = page.locator('#vs-panel a[data-settings-tab="hotkeys"]');
  await expect(link).toHaveText("Y");
  await link.click();
  await expect(page.locator("[data-hotkey-capture=push-to-talk]")).toHaveText("Y");
  for (const width of [1280,800]) {
    await page.setViewportSize({width,height:720});
    expect(await page.locator(".hotkeys-row").evaluateAll(rows => rows.every(el =>
      el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    const input = page.locator("[data-hotkey-capture=push-to-talk]");
    const reset = page.locator("[data-hotkey-reset=push-to-talk]");
    const box = (await input.boundingBox())!;
    expect((await reset.boundingBox())!.x).toBeGreaterThan(box.x + box.width);
  }
});

test("PTT disabled never closes the microphone when its key is released", async ({page}) => {
  await conversation(page, false, false);
  await page.evaluate(() => (window as any).ptt.join());
  await page.keyboard.press("Backquote");
  expect(await current(page)).toEqual([true, true, true, true]);
});

for (const desktop of [false, true]) {
  test(`focus fallback releases on blur (${desktop ? "unsupported key" : "browser"})`, async ({ page }) => {
    await conversation(page, desktop);
    await page.evaluate(async () => {
      if ((window as any).nativePtt) (window as any).nativePtt.fail = true;
      const p = (window as any).ptt;
      p.join();
      await p.ready();
    });
    await page.keyboard.down("Backquote");
    expect(await current(page)).toEqual(voiceOpen);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    expect(await current(page)).toEqual(idle);
    await page.keyboard.up("Backquote");
  });
}
