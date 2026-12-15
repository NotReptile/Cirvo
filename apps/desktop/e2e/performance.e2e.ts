import { test, expect } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) =>
    route.fulfill({
      json: route.request().url().endsWith("/realtime/ticket")
        ? { ticket: "qa-ticket" }
        : { items: [], registrationOpen: false },
    }),
  );
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  // Production bootstrap shows the shell before the first channel response arrives.
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(0));
});

test("opening menus leaves history intact and updating one row preserves the rest", async ({page}) => {
  const result = await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(3000);
    const state = qa.state();
    const list = document.querySelector<HTMLElement>("#message-list")!;
    const first = list.firstElementChild;
    const last = list.lastElementChild;
    const count = list.childElementCount;
    list.scrollTop = Math.round(list.scrollHeight / 2);
    state.stickToBottom = false;
    const before = list.scrollTop;
    const observer = new MutationObserver(()=>{});
    observer.observe(list,{subtree:true,attributes:true,childList:true,characterData:true});
    state.workspaceMenuOpen = true;
    qa.render();
    const mutations = observer.takeRecords().length;
    observer.disconnect();
    const after = list.scrollTop;
    const idx = state.messages.length - 2;
    state.messages[idx] = {...state.messages[idx],body:"revised row"};
    qa.render();
    const revised = list.querySelector('[data-id="qa-message-2998"] .message-body')?.textContent?.trim();
    const kept = first === list.firstElementChild && last === list.lastElementChild;
    state.messages.splice(idx,1);
    qa.render();
    const removed = !list.querySelector('[data-id="qa-message-2998"]');
    state.messages = [];
    qa.render();
    return {count,mutations,before,after,kept,revised,removed,empty:list.childElementCount===0};
  });
  expect(result).toMatchObject({mutations:0,kept:true,revised:"revised row",removed:true,empty:true});
  expect(result.count).toBeGreaterThan(0);
  expect(result.count).toBeLessThan(3000);
  expect(result.after).toBe(result.before);
});

test("repeatable render measurements at 50, 1500 and 3000 messages", async ({
  page,
}) => {
  const results: unknown[] = [];
  for (const count of [50, 1500, 3000]) {
    const measurements = await page.evaluate((count) => {
      const qa = (window as any).__CIRVO_QA__;
      const initial = qa.seed(count);
      return {
        count,
        initial,
        runs: Array.from({ length: 5 }, () => qa.measure()),
      };
    }, count);
    results.push(measurements);
  }
  const dir = resolve("../../dev-notes/perf");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(
      dir,
      process.env.CIRVO_PERF_BASELINE ? "baseline.json" : "current.json",
    ),
    JSON.stringify(results, null, 2),
  );
  expect(results).toHaveLength(3);
});
