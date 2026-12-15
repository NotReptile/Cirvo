import { expect, test, type Page } from "@playwright/test";
import type { Channel, ChannelCategory } from "../src/app/types";

const workspaceId = "qa-ws";
const category = { id: "created", workspaceId, name: "Чаты", position: 3, createdAt: "2026-10-01T12:01:00Z" };
const channel = { id: "room", workspaceId, name: "новости", kind: "text", isPrivate: false,
  position: 0, categoryId: category.id, createdAt: "2026-10-01T12:03:00Z" };

async function emit(page: Page, event: string, payload: ChannelCategory | Channel) {
  await page.evaluate(e => (window as any).__CIRVO_QA__.event(e), { event, workspaceId, payload });
}

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(({ category, channel }) => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(3);
    const state = qa.state();
    state.categories = [
      { ...category, id: "same-title", position: 1 },
      { ...category, id: "later", name: "Архив", position: 2, createdAt: "2026-10-01T12:02:00Z" },
    ];
    state.channels.push({ ...channel, categoryId: "same-title", id: "neighbor", topic: "Старая тема" });
    qa.render();
  }, { category, channel });
});

async function createCategory(page: Page) {
  await page.locator("#open-ws-menu").click();
  await page.locator('[data-ws-menu="create-category"]').click();
  await page.locator(".dlg-prompt-input").fill(category.name);
  await page.locator(".dlg-confirm").click();
}

test("a late POST and realtime messages cannot add items to a newly selected workspace", async ({ page }) => {
  await page.route("**/workspaces/qa-ws/categories", async route => {
    await page.evaluate(() => {
      const state = (window as any).__CIRVO_QA__.state();
      state.selectedWorkspaceId = "other";
      state.categories = [];
      state.channels = [];
    });
    await route.fulfill({ status: 201, json: category });
  });
  const completed = page.evaluate(async () => {
    const { createCategoryFlow } = await import("/src/app/ui/channelView.ts");
    await createCategoryFlow("qa-ws");
  });
  await page.locator(".dlg-prompt-input").fill(category.name);
  await page.locator(".dlg-confirm").click();
  await completed;
  await emit(page, "category.created", category);
  await emit(page, "channel.created", channel);
  expect(await page.evaluate(() => {
    const { categories, channels, selectedWorkspaceId } = (window as any).__CIRVO_QA__.state();
    return [selectedWorkspaceId, categories, channels];
  })).toEqual(["other", [], []]);
});

test("cloning a channel also uses one copy when realtime wins the race", async ({ page }) => {
  const copy = { ...channel, categoryId: null, id: "copy", name: "общий-копия" };
  await page.route("**/workspaces/qa-ws/channels", async route => {
    await emit(page, "channel.created", copy);
    await emit(page, "channel.updated", { ...copy, name: "Переименован" });
    await route.fulfill({ status: 201, json: copy });
  });
  await page.locator('[data-ch="qa-chat"]').click({ button: "right" });
  const response = page.waitForResponse("**/workspaces/qa-ws/channels");
  await page.locator('[data-channel-action="clone"]').click();
  await (await response).finished();
  await emit(page, "channel.created", copy);
  await expect(page.locator('[data-ch="copy"] .channel-name')).toHaveText(["Переименован"]);
  await expect(page.locator('[data-ch="qa-chat"].active')).toHaveCount(1);
});

for (const first of ["realtime", "HTTP"]) {
  test(`one category and one channel after creation, updates and replay (${first} first)`, async ({ page }) => {
    const requests: unknown[] = [];
    await page.route("**/workspaces/qa-ws/categories", async route => {
      requests.push(route.request().postDataJSON());
      if (first === "realtime") await emit(page, "category.created", category);
      await route.fulfill({ status: 201, json: category });
    });
    await createCategory(page);
    const created = page.locator('[data-category-collapse="created"]');
    await expect(created).toHaveCount(1);
    if (first === "HTTP") await emit(page, "category.created", category);
    await expect(page.locator("[data-category-collapse] .ch-category-label")).toHaveText(["Чаты", "Архив", "Чаты"]);

    // A redelivered create must not undo newer changes to either object.
    const moved = { ...category, name: "Обсуждения", position: 2 };
    await emit(page, "category.updated", moved);
    await emit(page, "category.created", category);
    await expect(page.locator("[data-category-collapse] .ch-category-label")).toHaveText(["Чаты", "Обсуждения", "Архив"]);
    const edited = { ...channel, position: 4, topic: "Свежая тема", actions: ["channel.view"] };
    await page.route("**/workspaces/qa-ws/channels", async route => {
      requests.push(route.request().postDataJSON());
      if (first === "realtime") {
        await emit(page, "channel.created", channel);
        await emit(page, "channel.updated", edited);
      }
      await route.fulfill({ status: 201, json: channel });
    });
    await created.hover();
    await page.locator('[data-create-in-category="created"]').click();
    const options = (selector: string) => page.locator(selector + " option").evaluateAll(rows =>
      rows.map(row => (row as HTMLOptionElement).value));
    const sorted = ["", "same-title", "created", "later"];
    expect(await options("#create-channel-category")).toEqual(sorted);
    await expect(page.locator("#create-channel-category")).toHaveValue("created");
    await page.locator("#create-channel-name").fill(channel.name);
    await page.locator("#create-channel-submit").click();
    await expect(page.locator(".cc-modal")).toHaveCount(0);
    if (first === "HTTP") {
      await emit(page, "channel.created", channel);
      await emit(page, "channel.updated", edited);
    }
    await emit(page, "channel.created", channel);
    await emit(page, "category.created", category);
    await expect(page.locator('[data-cat-id="created"][data-ch="room"].active')).toHaveCount(1);
    await expect(page.locator('[data-cat-id="same-title"][data-ch="neighbor"]')).toHaveCount(1);
    const { categories, channels } = await page.evaluate(() => {
      const { categories, channels } = (window as any).__CIRVO_QA__.state();
      return { categories, channels };
    });
    expect(categories).toHaveLength(3);
    expect(categories).toContainEqual(moved);
    expect(channels).toHaveLength(4);
    expect(channels).toContainEqual(edited);
    expect(channels).toContainEqual({ ...channel, categoryId: "same-title", id: "neighbor", topic: "Старая тема" });
    expect(requests).toEqual([{ name: category.name }, {
      name: channel.name, kind: channel.kind, categoryId: category.id, isPrivate: false,
    }]);
    await page.locator('[data-ch="room"]').hover();
    await page.locator('[data-ch-settings="room"]').click();
    expect(await options("#cs-category")).toEqual(sorted);
    await expect(page.locator("#cs-category")).toHaveValue("created");
  });
}
