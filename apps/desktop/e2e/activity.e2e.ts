import { expect, test, type Page } from "@playwright/test";

const titles = [
  "Плейлист для вечернего матча уже в нашем канале",
  "На следующей встрече обсудим плейлист и обновление сервера.",
  "Плейлист недели · электронная музыка и спокойный фанк",
  "Обновили плейлист для всех участников сообщества.",
  "Кто хочет дополнить плейлист своими треками?",
  "Плейлист старых записей перенесли в медиатеку.",
];
const hits = titles.map((body, index) => ({
  id: `qa-message-${index}`, authorId: `qa-user-${index % 3}`, body,
  channelId: "qa-chat", channelName: "общий",
  highlight: body.replace(/плейлист/i, "⟨MARK⟩$&⟨/MARK⟩"),
  createdAt: new Date(Date.UTC(2026, 11, 12, 16, -35 * index)).toISOString(),
}));
const events = [
  "message.pinned", "channel.updated", "invite.created", "user.created",
  "channel.created", "role.updated", "message.deleted", "voice.moderation_updated",
  "invite.used", "workspace.updated", "channel.permissions.updated", "message.unpinned",
].map((action, index) => ({
  id: `event-${index}`, action, actorId: `qa-user-${index % 3}`,
  targetType: action.split(".")[0], targetId: "qa-chat",
  channelId: action.startsWith("message.") ? "qa-chat" : undefined,
  createdAt: new Date(Date.UTC(2026, 11, index < 5 ? 13 : 12, 16, -29 * index)).toISOString(),
}));

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.route("**/qa-chat/pins", route => route.fulfill({ json: { items: hits.slice(0, 4) } }));
  await page.route("**/qa-ws/search?*", route => route.fulfill({ json: { items: hits } }));
  await page.route("**/qa-ws/audit?*", route => route.fulfill({ json: { items: events } }));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(12);
    const state = qa.state();
    state.workspaces[0].name = "Studio";
    ["Luna", "Alex", "Kira"].forEach((name, i) => { state.members[i].displayName = name; });
    qa.render();
  });
});

test("pins support keyboard navigation, retry and outside clicks without reloading chat", async ({ page }) => {
  const button = page.locator("#open-pins");
  const chat = await page.locator("#message-list").elementHandle();
  await page.route("**/qa-chat/pins", route => route.fulfill({ status: 500, body: "{}" }), { times: 1 });
  await button.click();
  await expect(page.locator("#pins-retry")).toBeVisible();
  await page.locator("#pins-retry").click();
  await expect(page.locator(".pin-row")).toHaveCount(4);
  await expect(page.locator("#pins-close")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".pin-row").nth(1)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await page.locator(".channel-header").click({ position: { x: 8, y: 8 } });
  await expect(page.locator(".pins-popup")).toHaveCount(0);
  expect(await chat!.evaluate(node => node === document.querySelector("#message-list"))).toBe(true);
  await button.click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await expect(page.locator(".pins-popup")).toHaveCount(0);
});

test("clearing search invalidates an in-flight response and highlights are escaped", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/qa-ws/search?*", async route => {
    await gate;
    await route.fulfill({ json: { items: hits } });
  }, { times: 1 });
  await page.locator("#open-search").click();
  const input = page.locator("#search-input");
  await expect(input).toBeFocused();
  const pending = page.waitForRequest("**/qa-ws/search?*");
  await input.fill("old");
  await pending;
  await page.locator("#search-clear").click();
  const completed = page.waitForResponse("**/qa-ws/search?*");
  release();
  await (await completed).finished();
  await expect(input).toBeFocused();
  await expect(page.locator("#search-content")).toContainText("Введите минимум");
  await expect(page.locator(".search-hit")).toHaveCount(0);
  await page.route("**/qa-ws/search?*", route => route.fulfill({ json: { items: [
    { ...hits[0], highlight: "<img src=x>⟨MARK⟩Плейлист⟨/MARK⟩" }, hits[1],
  ] } }));
  await page.route("**/qa-ws/search?*", route => route.fulfill({ status: 500, body: "{}" }), { times: 1 });
  await input.fill("плейлист");
  await page.locator("#search-retry").click();
  await expect(page.locator(".search-mark").first()).toHaveText("Плейлист");
  await expect(page.locator(".search-hit img")).toHaveCount(0);
  await input.press("ArrowDown");
  await expect(page.locator(".search-hit").first()).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(input).toBeFocused();
  await input.press("Enter");
  await expect(page.locator(".search-modal")).toHaveCount(0);
});

test("audit filters stay focused, reset together and keep exports separate", async ({ page }, info) => {
  await page.route("**/qa-ws/audit?*", route => route.fulfill({ status: 500, body: "{}" }), { times: 1 });
  await page.locator("#open-audit").click();
  await page.locator("#audit-retry").click();
  await expect(page.locator(".activity-event")).toHaveCount(12);
  const author = page.locator("#audit-filter-actor");
  await expect(author).toBeFocused();
  await expect(author).toHaveCSS("line-height", "20px");
  await page.locator(".activity-filters").screenshot({path:info.outputPath("audit-filters.png")});
  const filter = await page.locator("#audit-filter-action").elementHandle();
  await author.pressSequentially("una");
  await expect(page.locator(".activity-event")).toHaveCount(4);
  await expect(author).toBeFocused();
  expect(await filter!.evaluate(node => node === document.querySelector("#audit-filter-action"))).toBe(true);
  await page.locator("#audit-filter-from").evaluate((e: HTMLInputElement) => {
    e.value = "2026-12-13";
    e.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.locator(".activity-event")).toHaveCount(2);
  await page.locator("#audit-filter-to").evaluate((e: HTMLInputElement) => {
    e.value = "2026-12-12";
    e.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.locator("#audit-export-csv")).toBeDisabled();
  await expect(page.locator("#audit-export-full")).toBeDisabled();
  await page.locator("#audit-filter-clear").click();
  await expect(author).toHaveValue("");
  await expect(page.locator("#audit-filter-from")).toHaveValue("");
  await expect(page.locator(".activity-event")).toHaveCount(12);
  await author.fill("Kira");
  await page.locator("#audit-filter-action").selectOption("invite.created", { force: true });
  await expect(page.locator(".activity-event")).toHaveCount(1);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/qa-ws/audit/export*", async route => {
    await gate;
    await route.fulfill({ status: 500, body: "{}" });
  }, { times: 1 });
  await page.locator("#audit-export-full").click();
  await expect(page.locator("#audit-export-full")).toBeDisabled();
  release();
  await expect(page.locator(".activity-footer [role=alert]")).toBeVisible();
  await expect(page.locator("#audit-export-full")).toBeEnabled();
  await page.route("**/qa-ws/audit/export*", route => route.fulfill({ contentType: "text/csv", body: "audit" }));
  const requested = page.waitForRequest("**/qa-ws/audit/export*");
  const downloaded = page.waitForEvent("download");
  await page.locator("#audit-export-full").click();
  expect(new URL((await requested).url()).search).toBe("?action=invite.created");
  await downloaded;
});

async function contained(page: Page, selector: string) {
  const panel = page.locator(selector);
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const fits = rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
    return fits && el.scrollWidth <= el.clientWidth + 1 &&
      Array.from(el.querySelectorAll(".activity-footer, .activity-filters, .activity-row, .activity-period"))
        .every(child => child.scrollWidth <= child.clientWidth + 1);
  })).toBe(true);
}

for (const [theme, language, width, height] of [
  ["horizon", "ru", 1240, 810],
  ["light", "en", 800, 600],
  ["sakura", "ru", 640, 480],
] as const) {
  test(`activity panels stay readable on ${theme} at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(async ({ theme, language }) => {
      const qa = (window as any).__CIRVO_QA__;
      const i18n = "/src/app/i18n.ts", appearance = "/src/app/appearance.ts";
      (await import(i18n)).setLocale(language);
      (await import(appearance)).updateAppearance({ theme, panelOpacity: 25, glassBlur: 0, useThemeWallpaper: true });
      qa.render();
    }, { theme, language });
    for (const panel of ["pins", "search", "audit"]) {
      await page.locator(`#open-${panel}`).click();
      if (panel === "search") await page.locator("#search-input").fill("плейлист");
      await expect(page.locator(panel === "search" ? ".search-hit" : panel === "audit" ? ".activity-event" : ".pin-row").first()).toBeVisible();
      await contained(page, panel === "pins" ? ".pins-popup" : `.${panel}-modal`);
      if (panel === "audit") {
        const row = page.locator(".activity-filters");
        await expect(row.locator(".activity-period .cirvo-input-trigger")).toHaveCount(2);
        const layout = await row.evaluate(el => [...el.children].map(c => {
          const { top, bottom } = c.getBoundingClientRect();
          return { top, bottom };
        }));
        expect(Math.max(...layout.map(r => r.bottom)) - Math.min(...layout.map(r => r.top))).toBeLessThanOrEqual(35);
        await expect(row.locator("#audit-filter-clear")).toHaveAccessibleName(language === "en" ? "Reset" : "Сбросить");
      }
      await page.mouse.move(2, 2);
      await page.screenshot({ path: testInfo.outputPath(`${theme}-${panel}.png`), animations: "disabled" });
      if (panel === "audit" && theme === "sakura") {
        const period = page.locator(".activity-period");
        await period.locator("svg").first().click();
        await expect(page.locator(".cirvo-input-picker")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(period.locator(".cirvo-input-trigger").first()).toBeFocused();
        await period.locator("input").evaluateAll(inputs => inputs.forEach((input, index) => {
          (input as HTMLInputElement).value = index ? "2026-12-13" : "2026-12-12";
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }));
        expect(await period.locator("button").evaluateAll(inputs =>
          inputs.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
        await page.screenshot({ path: testInfo.outputPath("narrow-range.png"), animations: "disabled" });
      }
      if (language === "en") await page.locator(".activity-close").first().click();
      else await page.keyboard.press("Escape");
      await expect(page.locator(".activity-modal,.activity-pins")).toHaveCount(0);
      await expect(page.locator(`#open-${panel}`)).toBeFocused();
    }
  });
}
