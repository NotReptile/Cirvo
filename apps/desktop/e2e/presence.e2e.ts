import { expect, test, type Page } from "@playwright/test";

type StatusPatch = { durationMinutes?: number; mode?: string; customStatus?: string; automatic?: boolean; expectedMode?: string; expectedUpdatedAt?: string };

async function mockStatus(page: Page, initial: { presenceMode: string; customStatus?: string; autoIdle?: boolean; presenceExpiresAt?: string | null }) {
  const writes: StatusPatch[] = [];
  const profile = { presenceExpiresAt: null as string | null, customStatus: "", autoIdle: false, ...initial, updatedAt: new Date().toISOString() };
  await page.evaluate(initial => {
    const qa = (window as any).__CIRVO_QA__;
    Object.assign(qa.state().me, initial);
    qa.render();
  }, profile);
  await page.route("**/users/me/status", async route => {
    const patch: StatusPatch = route.request().postDataJSON();
    writes.push(patch);
    if (!patch.automatic || (patch.expectedMode === profile.presenceMode && patch.expectedUpdatedAt === profile.updatedAt)) {
      if (patch.mode) {
        profile.presenceMode = patch.mode;
        profile.presenceExpiresAt = patch.durationMinutes ? new Date(Date.now() + patch.durationMinutes * 60_000).toISOString() : null;
        profile.autoIdle = patch.mode === "idle" && Boolean(patch.automatic);
      }
      if (patch.customStatus !== undefined) profile.customStatus = patch.customStatus;
      profile.updatedAt = new Date(Date.parse(profile.updatedAt) + 1).toISOString();
    }
    await route.fulfill({ json: { ...profile, customStatus: profile.customStatus || undefined } });
  });
  return writes;
}

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => { const qa = (window as any).__CIRVO_QA__; qa.seed(20); qa.render(); });
});

test("Windows activity from Tauri polling prevents automatic idle and restores online", async ({ page }) => {
  await page.clock.install();
  const writes = await mockStatus(page, { presenceMode: "online", customStatus: "Working" });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
    const system = { commands: [] as string[], idle: 1_000 };
    (window as any).systemActivityTest = system;
    (window as any).__TAURI_INTERNALS__ = {
      async invoke(command: string) {
        system.commands.push(command);
        if (command !== "system_idle_ms") throw new Error("unexpected command");
        return system.idle;
      },
    };
    const qa = (window as any).__CIRVO_QA__;
    qa.presence.startIdleAutoDetect();
    qa.presence.setWindowIdle(301_000);
  });
  await page.clock.fastForward(5_000);
  await expect.poll(() => page.evaluate(() => (window as any).systemActivityTest.commands)).toEqual(["system_idle_ms"]);
  expect(writes).toEqual([]);
  await page.evaluate(() => { (window as any).systemActivityTest.idle = 301_000; });
  await page.clock.fastForward(5_000);
  await expect.poll(() => writes).toEqual([{ mode: "idle", automatic: true, expectedMode: "online", expectedUpdatedAt: expect.any(String) }]);
  await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.presence.idleAuto())).toBe(true);
  await page.evaluate(() => (window as any).__CIRVO_QA__.presence.saveCustomStatus("Working elsewhere"));
  expect(writes[1]).toEqual({ customStatus: "Working elsewhere" });
  expect(await page.evaluate(() => (window as any).__CIRVO_QA__.presence.idleAuto())).toBe(true);
  await page.evaluate(() => { (window as any).systemActivityTest.idle = 1_000; });
  await page.clock.fastForward(5_000);
  await expect.poll(() => writes[2]).toEqual({ mode: "online", automatic: true, expectedMode: "idle", expectedUpdatedAt: expect.any(String) });
  await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.presence.idleAuto())).toBe(false);
  expect(await page.evaluate(() => (window as any).__CIRVO_QA__.state().me.customStatus)).toBe("Working elsewhere");
});

for (const autoIdle of [true, false]) {
  test(`session bootstrap retains ${autoIdle ? "automatic" : "manual"} idle from the self profile`, async ({ page }) => {
    const writes = await mockStatus(page, { presenceMode: "idle", autoIdle, customStatus: "Preserved" });
    const me = await page.evaluate(() => (window as any).__CIRVO_QA__.state().me);
    await page.route("**/api/v1/users/me", route => route.fulfill({ json: me }));
    let release!: () => void;
    const workspacesBlocked = new Promise<void>(resolve => { release = resolve; });
    const workspacesRequest = page.waitForRequest(request => new URL(request.url()).pathname === "/api/v1/workspaces");
    await page.route("**/api/v1/workspaces", async route => {
      await workspacesBlocked;
      await route.fulfill({ json: { items: [] } });
    });
    try {
      await page.evaluate(async () => {
        (window as any).__CIRVO_QA__.state().me = null;
        const sessionPath = "/src/app/ui/session.ts";
        const { bootstrapSession } = await import(sessionPath);
        void bootstrapSession();
      });
      await workspacesRequest;
      if (autoIdle) {
        await expect.poll(() => writes).toEqual([{ mode: "online", automatic: true, expectedMode: "idle", expectedUpdatedAt: me.updatedAt }]);
      } else {
        await page.evaluate(async () => {
          window.dispatchEvent(new Event("focus"));
          await (window as any).__CIRVO_QA__.presence.checkIdle(0);
        });
        expect(writes).toEqual([]);
        expect(await page.evaluate(() => (window as any).__CIRVO_QA__.state().me.presenceMode)).toBe("idle");
      }
    } finally { release(); }
  });
}

test("private auto idle survives the accompanying public event and exits on window focus", async ({ page }) => {
  const writes = await mockStatus(page, { presenceMode: "idle", autoIdle: true });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const { id, updatedAt } = qa.state().me;
    qa.state().me.presenceMode = "online";
    qa.state().me.autoIdle = false;
    qa.presence.startIdleAutoDetect();
    qa.presence.setWindowIdle(301_000);
    qa.event({ event: "presence.self.updated", payload: { userId: id, mode: "idle", autoIdle: true, sessionId: "other-device", updatedAt } });
    qa.event({ event: "presence.updated", payload: { userId: id, mode: "idle", updatedAt } });
  });
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => (window as any).__CIRVO_QA__.presence.idleAuto())).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => writes.map(patch => patch.mode)).toEqual(["online"]);
  expect(await page.evaluate(() => (window as any).__CIRVO_QA__.presence.idleAuto())).toBe(false);
});

test("a CAS no-op takes the newer server revision even when a private event arrived in flight", async ({ page }) => {
  const stale = "2026-12-03T19:00:00.123100Z";
  const intervening = "2026-12-03T19:00:00.123200Z";
  const server = "2026-12-03T19:00:00.123300Z";
  const recovered = "2026-12-03T19:00:00.123400Z";
  await page.evaluate(updatedAt => {
    const qa = (window as any).__CIRVO_QA__;
    Object.assign(qa.state().me, { presenceMode: "idle", autoIdle: true, updatedAt });
    qa.presence.setWindowIdle(0);
  }, stale);
  const attempts: string[] = [];
  await page.route("**/users/me/status", async route => {
    const patch: StatusPatch = route.request().postDataJSON();
    attempts.push(patch.expectedUpdatedAt!);
    if (patch.expectedUpdatedAt === stale) {
      await page.evaluate(updatedAt => {
        const qa = (window as any).__CIRVO_QA__;
        qa.event({ event: "presence.self.updated", payload: { userId: qa.state().me.id, mode: "idle", autoIdle: true, sessionId: "other-device", updatedAt } });
      }, intervening);
      await route.fulfill({ json: { presenceMode: "idle", autoIdle: true, updatedAt: server } });
    } else {
      await route.fulfill({ json: { presenceMode: "online", autoIdle: false, updatedAt: recovered } });
    }
  });
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    await qa.presence.checkIdle(null);
    await qa.presence.checkIdle(null);
  });
  expect(attempts).toEqual([stale, server]);
  await page.evaluate(updatedAt => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "presence.self.updated", payload: { userId: qa.state().me.id, mode: "idle", autoIdle: true, sessionId: "other-device", updatedAt } });
  }, intervening);
  expect(await page.evaluate(() => (window as any).__CIRVO_QA__.state().me.presenceMode)).toBe("online");
});

for (const [voice, call] of [["active", "idle"], ["media-reconnecting", "idle"], ["idle", "active"]]) {
  test(`participation keeps presence active (${voice} voice, ${call} DM)`, async ({ page }) => {
    const writes = await mockStatus(page, { presenceMode: "idle", autoIdle: true });
    await page.evaluate(async ([voiceState, callState]) => {
      const qa = (window as any).__CIRVO_QA__;
      Object.assign(qa.state(), {
        voiceSnapshot: { ...qa.state().voiceSnapshot, state: voiceState, participants: [] },
        callSnapshot: { ...qa.state().callSnapshot, state: callState },
      });
      qa.presence.setWindowIdle(600_000);
      await qa.presence.checkIdle(600_000);
      await qa.presence.checkIdle(600_000);
    }, [voice, call]);
    expect(writes).toEqual([{ mode: "online", automatic: true, expectedMode: "idle", expectedUpdatedAt: expect.any(String) }]);
  });
}

test("web fallback returns online on app input and preserves manual idle, DND and invisible", async ({ page }) => {
  const writes = await mockStatus(page, { presenceMode: "online" });
  await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    qa.presence.startIdleAutoDetect();
    qa.presence.setWindowIdle(301_000);
    await qa.presence.checkIdle(null);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
  });
  await expect.poll(() => writes.map(value => value.mode)).toEqual(["idle", "online"]);
  const manual = ["idle", "dnd", "invisible"];
  for (const mode of manual) {
    await page.evaluate(async mode => {
      const qa = (window as any).__CIRVO_QA__;
      await qa.presence.saveStatus(mode);
      qa.presence.setWindowIdle(301_000);
      await qa.presence.checkIdle(0);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    }, mode);
    await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.state().me.presenceMode)).toBe(mode);
    expect(await page.evaluate(() => (window as any).__CIRVO_QA__.presence.idleAuto())).toBe(false);
  }
  expect(writes.slice(2)).toEqual(manual.map(mode => ({ mode })));
});

test("status choices save instantly and the separate text field autosaves, submits and clears", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("cirvo:locale", "en"));
  await page.reload();
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(20);
    qa.render();
  });
  const writes = await mockStatus(page, { presenceMode: "idle" });
  await page.locator("#open-self-profile").click();
  await page.getByRole("button", { name: "Change status (Idle)" }).hover();
  const menu = page.getByRole("dialog", { name: "My status" });
  await expect(menu.getByRole("radio", { name: "Idle" })).toBeChecked();
  for (const size of [{ width: 1280, height: 800 }, { width: 800, height: 600 }]) {
    await page.setViewportSize(size);
    await expect.poll(async () => {
      const box = await menu.boundingBox();
      return box && Math.min(box.x, box.y, size.width - box.x - box.width, size.height - box.y - box.height);
    }).toBeGreaterThanOrEqual(7);
  }
  const statusText = menu.getByRole("textbox", { name: "Profile status" });
  await statusText.fill("Away for lunch");
  await expect(menu.getByRole("status")).toHaveText("Saved");
  expect(writes).toEqual([{ customStatus: "Away for lunch" }]);

  await statusText.fill("Back soon");
  await statusText.press("Enter");
  await expect(menu.getByRole("status")).toHaveText("Saved");
  await menu.getByRole("button", { name: "Clear profile status" }).click();
  await expect(statusText).toHaveValue("");
  await expect(menu.getByRole("status")).toHaveText("Saved");
  await menu.getByRole("radio", { name: "Do not disturb" }).click();
  await expect.poll(() => writes).toEqual([{ customStatus: "Away for lunch" }, { customStatus: "Back soon" }, { customStatus: "" }, { mode: "dnd" }]);
  await expect(page.getByRole("button", { name: "Change status (Do not disturb)" })).toHaveAccessibleDescription("");
  await menu.getByRole("radio", { name: "Invisible" }).hover();
  const durations = menu.locator('[data-duration-mode="invisible"]');
  const restingColor = await durations.first().evaluate(button => getComputedStyle(button).backgroundColor);
  for (const duration of await durations.all()) {
    await duration.hover();
    await expect(duration).not.toHaveCSS("background-color", restingColor);
  }
  await expect(durations.first()).toHaveCSS("background-color", restingColor);
  await durations.first().click();
  await expect.poll(() => writes.at(-1)).toEqual({ mode: "invisible", durationMinutes: 15 });
  await expect(page.getByRole("button", { name: "Change status (Invisible)" })).toHaveAccessibleDescription(/^until /);
  await expect(menu.locator('[data-status-mode="invisible"] .status-menu-auto')).toHaveText(/^until /);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({ event: "presence.self.updated", payload: {
      userId: qa.state().me.id, mode: "invisible", presenceExpiresAt: null,
      updatedAt: new Date(Date.parse(qa.state().me.updatedAt) + 1).toISOString(),
    } });
  });
  await expect(page.locator("#profile-status-duration")).toHaveCount(0);
  await expect(menu.locator('[data-duration-mode="invisible"][data-minutes="0"]')).toHaveText("Forever");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(page.locator("#open-status")).toBeFocused();
});

test("invisible public events stay private and a late member snapshot cannot replace realtime", async ({ page }) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().me.presenceMode = "invisible"; qa.state().me.customStatus = "private";
    const revision = qa.presence.presenceRevision();
    qa.event({ event: "presence.updated", payload: { userId: "qa-user-0", mode: "dnd", customStatus: "fresh" } });
    qa.presence.applyPresenceSnapshot("qa-user-0", { presenceMode: "online", customStatus: "old" }, revision);
    qa.event({ event: "presence.updated", payload: { userId: qa.state().me.id, mode: "offline", customStatus: "" } });
  });
  await expect.poll(() => page.evaluate(() => (window as any).__CIRVO_QA__.presence.resolveUserPresence("qa-user-0"))).toEqual({ mode: "dnd", online: true, customStatus: "fresh" });
  expect(await page.evaluate(() => { const qa = (window as any).__CIRVO_QA__; return qa.presence.resolveUserPresence(qa.state().me.id); })).toEqual({ mode: "invisible", online: false, customStatus: "private" });
});
