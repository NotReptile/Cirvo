import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", r => r.fulfill({ json: { items: [], actions: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(5));
  await page.locator("#ws-rail-dm").click();
});

test("adding a friend keeps the toggle in place, including a presence update and Escape", async ({ page }) => {
  const toggle = page.locator("#friend-add-toggle");
  const input = page.locator("#friend-add-input");
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 600 });
    await expect(toggle).toHaveAccessibleName("Добавить друга");
    const box = await toggle.boundingBox();
    await toggle.click();
    await expect(toggle).toHaveAccessibleName("Закрыть");
    await expect(input).toBeFocused();
    expect(await toggle.boundingBox()).toEqual(box);
    await input.fill("@Alex");
    await page.evaluate(() => {
      const qa = (window as any).__CIRVO_QA__;
      qa.event({ event: "presence.updated", payload: { userId: "qa-user-1", mode: "idle" } });
      qa.render();
    });
    await expect(input).toHaveValue("@Alex");
    await expect(input).toBeFocused();
    await input.press("Escape");
    await expect(input).toBeHidden();
    await expect(toggle).toBeFocused();
    expect(await toggle.boundingBox()).toEqual(box);
    expect(await page.locator(".dm-home").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  }
});

test("a request uses the login, ignores duplicate submits and only clears the draft on success", async ({ page }) => {
  const requests: unknown[] = [];
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/friends/requests", async route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      await wait;
      return route.fulfill({ status: 404, json: { error: { code: "resource_not_found", message: "user not found" } } });
    }
    await route.fulfill({ json: { status: "pending_out" } });
  });
  const input = page.locator("#friend-add-input");
  const send = page.locator("#friend-add-form button");
  await page.locator("#friend-add-toggle").click();
  await input.fill(" @ ");
  await send.click();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  expect(requests).toEqual([]);
  await input.fill(" @Alex ");
  await input.press("Enter");
  try {
    await expect.poll(() => requests).toEqual([{ username: "alex" }]);
    await expect(send).toBeDisabled();
    await page.locator("#friend-add-form").evaluate(form => (form as HTMLFormElement).requestSubmit());
  } finally {
    release();
  }
  await expect(input).toHaveAttribute("aria-invalid", "true");
  await expect(input).toHaveValue(" @Alex ");
  await input.fill("Luna");
  await expect(input).toHaveAttribute("aria-invalid", "false");
  await send.click();
  await expect(page.locator("#friend-add-feedback")).toContainText("@luna");
  await expect(input).toHaveValue("");
  expect(requests).toEqual([{ username: "alex" }, { username: "luna" }]);
  await page.locator("#friend-add-toggle").click();
  await expect(input).toBeHidden();
});

test("direct messages use the same login convention without sending a friend request", async ({ page }) => {
  const writes: unknown[] = [];
  await page.route("**/api/v1/dm", async route => {
    if (route.request().method() === "POST") writes.push(route.request().postDataJSON());
    await route.fulfill({ status: 404, json: { error: { message: "user not found" } } });
  });
  const find = page.locator("#dm-find-input");
  await find.fill(" @Alex ");
  await find.press("Enter");
  await expect.poll(() => writes).toEqual([{ username: "alex" }]);
  await expect(find).toHaveValue(" @Alex ");
});
