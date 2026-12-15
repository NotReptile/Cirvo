import { expect, test, type Page } from "@playwright/test";

const owner = {
  id: "owner", workspaceId: "qa-ws", name: "Владелец", code: "owner", position: 1000, system: true,
  hoisted: true, color: "#fa7979", memberUserIds: ["qa-me"], baseActionMask: ["role.manage", "message.write"],
};
const helper = {
  ...owner, id: "helper", name: "Помощник", code: "helper", position: 10, system: false,
  color: "#59c6ba", memberUserIds: ["qa-user-1"], baseActionMask: ["channel.view", "message.write"],
};
const invite = {
  id: "inv", code: "JOIN-CIRVO", workspaceId: "qa-ws", createdBy: "qa-user-1",
  usedCount: 1, maxUses: 2, channelId: "qa-chat",
};

async function open(page: Page, locale = "ru") {
  await page.addInitScript(locale => {
    localStorage.setItem("cirvo:locale", locale);
    localStorage.setItem("cirvo:appearance", JSON.stringify({theme: locale === "en" ? "light" : "horizon"}));
  }, locale);
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", r => r.fulfill({ json: {items: []} }));
  await page.route("**/workspaces/qa-ws/roles", r => r.fulfill({json: {items: [owner, helper]}}));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(({owner, helper}) => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    const state = qa.state();
    Object.assign(state.workspaceSettings, {
      workspaceId: "qa-ws", tab: "overview", draftName: state.workspaces[0].name, draftWelcome: "",
    });
    state.wsRoles = [owner, helper];
    state.modal = "workspaceSettings";
    qa.render();
  }, {owner, helper});
}

test("role groups preserve hidden permissions and the protected owner action across a save", async ({page}) => {
  await page.setViewportSize({width: 800, height: 600});
  await open(page, "en");
  let saved: any;
  await page.route("**/workspaces/qa-ws/roles/owner", r => {
    saved = r.request().postDataJSON();
    return r.fulfill({json: {...owner, ...saved}});
  });
  await page.locator('[data-workspace-jump="roles"]').press("Enter");
  await expect(page.locator(".ws-role-heading h3")).toHaveText("Owner");
  await expect(page.locator('[data-role-locked="role.manage"]')).toContainText("Always on");
  await expect(page.locator('[data-role-action="role.manage"]')).toHaveCount(0);
  await page.getByRole("tab", {name: "Management"}).press("ArrowRight");
  await expect(page.getByRole("tab", {name: "Channels"})).toBeFocused();
  await page.locator('[data-role-action="channel.view"]').check();
  await page.getByRole("tab", {name: "Channels"}).press("ArrowRight");
  const write = page.locator('[data-role-action="message.write"]');
  await write.uncheck();
  await page.getByRole("tab", {name: "Messages"}).press("End");
  await expect(page.getByRole("tab", {name: "Voice"})).toBeFocused();
  await expect(write).toBeHidden();
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  await expect(page.getByRole("tab", {name: "Voice"})).toHaveAttribute("aria-selected", "true");
  await page.locator("#role-save").click();
  await expect(page.locator("#role-save")).toBeHidden();
  expect(saved.baseActionMask.sort()).toEqual(["channel.view", "role.manage"]);
  await page.getByRole("tab", {name: "Voice"}).press("Home");
  await expect(page.locator('[data-role-locked="role.manage"]')).toBeVisible();
});

test("inline role edits, member assignments and their counts remain independent", async ({page}) => {
  await page.setViewportSize({width: 420, height: 690});
  await open(page);
  const changes: string[] = [];
  await page.route("**/roles/helper/members/qa-user-2", r => {
    changes.push(r.request().method());
    return r.fulfill({status: 204});
  });
  await page.locator('[data-ws-tab="roles"]').click();
  await page.locator('[data-select-role="owner"]').press("ArrowRight");
  const next = page.locator('[data-select-role="helper"]');
  await expect(next).toBeFocused();
  await next.press("Enter");
  await page.locator("#role-appearance").press("Space");
  await page.locator("#role-name").fill("Техподдержка");
  await page.locator("#role-position").fill("111");
  await expect(page.locator(".ws-role-heading h3")).toHaveText("Техподдержка");
  await expect(page.locator(".ws-role-rank")).toContainText("111");
  await page.locator("#role-appearance").click();
  await expect(page.locator("#role-name")).toBeHidden();
  expect(await page.locator(".ws-role-hero").evaluate(el => el.scrollTop)).toBe(0);
  await expect(page.locator("[data-role-member]")).toHaveCount(0);
  await page.locator("#role-members").click();
  await page.locator(".role-members-panel input[type=search]").fill("qa_user_2");
  await expect(page.locator(".role-member-row:visible")).toHaveCount(1);
  await page.locator('[data-role-member="qa-user-2"]').check();
  await expect(next.locator(".role-count")).toHaveText("2");
  await expect(page.locator(".ws-role-heading")).toContainText("2 участника");
  await expect(page.locator("#role-save")).toBeEnabled();
  await page.locator('[data-reset-changes="role-save"]').click();
  await expect(page.locator(".ws-role-heading h3")).toHaveText(helper.name);
  await expect(page.locator('[data-role-member="qa-user-2"]')).toBeChecked();
  await page.locator('[data-role-member="qa-user-2"]').uncheck();
  await expect(next.locator(".role-count")).toHaveText("1");
  expect(changes).toEqual(["POST", "DELETE"]);
});

test("overview shortcuts respect permissions and protect the draft, roster combines both filters", async ({page}) => {
  await open(page);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.capabilities.workspaceCapabilities.set("qa-ws", {mode: "known", actions: ["workspace.update"]});
    qa.render();
  });
  await expect(page.locator('[data-workspace-jump]')).toHaveCount(1);
  await expect(page.locator('[data-ws-tab="roles"], [data-ws-tab="invites"]')).toHaveCount(0);
  await page.locator("#ws-settings-name").fill("Черновик");
  await expect(page.locator(".ws-server-name")).toHaveText("Черновик");
  await page.locator('[data-workspace-jump="members"]').click();
  await page.locator('.settings-exit-dialog [value="discard"]').click();
  await expect(page.locator(".member-role, .member-kick")).toHaveCount(0);
  await page.locator("#ws-role-filter").selectOption("helper");
  await expect(page.locator(".management-count")).toHaveText("1");
  const search = page.locator(".ws-members input[type=search]");
  await search.fill("qa_user_5");
  await expect(page.locator(".community-empty")).toBeVisible();
  await search.fill("qa_user_1");
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  await expect(page.locator(".management-count")).toHaveText("1");
  await expect(page.locator(".members-table tr[data-member]:visible")).toHaveAttribute("data-member", "qa-user-1");
  await page.locator('[data-ws-tab="overview"]').click();
  await expect(page.locator(".ws-server-name")).toHaveText("Проверка Cirvo");
});

test("workspace invitations show author and scope, permit retry and create a server-wide code", async ({page}) => {
  await page.setViewportSize({width: 420, height: 690});
  await open(page);
  let attempts = 0, body: unknown;
  await page.route("**/workspaces/qa-ws/invites", r => {
    if (r.request().method() === "POST") {
      body = r.request().postDataJSON();
      return r.fulfill({json: {...invite, ...r.request().postDataJSON(), channelId: undefined, id: "new", code: "OPEN"}});
    }
    if (!attempts++) return r.fulfill({status: 500, json: {error: "retry"}});
    return r.fulfill({json: {items: [
      invite, {...invite, id: "revoked", revokedAt: "2026-10-12"}, {...invite, id: "other", workspaceId: "other"},
    ]}});
  });
  await page.locator('[data-ws-tab="invites"]').click();
  await page.locator("#invite-retry").click();
  await expect(page.locator(".invite-code")).toHaveText(invite.code);
  await expect(page.locator(".ws-invite-author")).toContainText("Участник 1");
  await expect(page.locator(".ws-invite-author")).toContainText("#общий");
  await page.locator('.new-invite [name="maxUses"]').fill("3");
  await page.locator('.new-invite [name="ttl"]').selectOption("3600");
  await page.locator("#create-invite button[type=submit]").click();
  await expect(page.locator("li[data-invite=new] .invite-copy")).toBeFocused();
  await expect(page.locator("li[data-invite=new] .ws-invite-author")).toContainText("Проверка Cirvo");
  expect(body).toEqual({maxUses: 3, expiresAt: expect.any(String)});
  expect(await page.locator(".ws-settings-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("a late list cannot replace invites from a new server", async ({page}) => {
  await open(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/workspaces/qa-ws/invites", async r => {
    await gate;
    await r.fulfill({json: {items: [invite]}});
  });
  const requested = page.waitForRequest("**/workspaces/qa-ws/invites");
  await page.evaluate(async () => {
    const path = "/src/app/ui/loaders.ts";
    (window as any).__oldInvites = (await import(path)).loadInvites();
  });
  await requested;
  await page.evaluate(async () => {
    const state = (window as any).__CIRVO_QA__.state();
    state.selectedWorkspaceId = "new-ws";
    state.invites = [];
    const path = "/src/app/ui/loaders.ts";
    await (await import(path)).loadInvites();
  });
  release();
  await page.evaluate(() => (window as any).__oldInvites);
  expect(await page.evaluate(() => (window as any).__CIRVO_QA__.state().invites)).toEqual([]);
});
