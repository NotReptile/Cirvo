import { expect, test } from "@playwright/test";

const assistantRole = {
  id: "qa-assistant-role", code: "bot.assistant", name: "Ассистент",
  bot: "assistant", assignable: false, system: true, baseActionMask: [],
  workspaceId: "qa-ws", memberUserIds: [], color: "#5865f2", position: 30, hoisted: true,
};
const humanRole = {
  ...assistantRole, id: "qa-human-role", code: "assistant", name: "Помощник модератора",
  bot: undefined, assignable: true, system: false, baseActionMask: ["message.write"],
};

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/server/assistant/status", route => route.fulfill({json:{enabled:true,state:"idle"}}));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(({ assistantRole, humanRole }) => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    qa.state().wsRoles = [assistantRole, humanRole];
    qa.state().members = [...qa.state().members, {
      userId: "assistant", username: "assistant", displayName: "Ассистент Cirvo",
      bot: "assistant", role: assistantRole.code, joinedAt: "2026-10-01T12:00:00Z",
    }];
    qa.render();
  }, { assistantRole, humanRole });
});

test("the assistant role has one managed member and preserves appearance editing", async ({ page }) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    const role = state.wsRoles[0];
    state.modal = "workspaceRoles";
    state.workspaceRoles = { workspaceId: "qa-ws", roles: state.wsRoles, selectedRoleId: role.id,
      loading: false, saving: false, error: null, draft: { ...role } };
    qa.render();
  });
  await expect(page.locator('[data-select-role="qa-assistant-role"] .role-count')).toHaveText("1");
  await expect(page.locator(".roles-members-grid .role-member-row")).toHaveCount(1);
  await expect(page.locator(".roles-members-grid")).toContainText("Ассистент Cirvo");
  await expect(page.locator(".roles-members-grid input")).toBeDisabled();
  await expect(page.locator("[data-role-action], #role-delete")).toHaveCount(0);
  let patch: unknown;
  await page.route("**/api/v1/workspaces/qa-ws/roles/qa-assistant-role", async (route) => {
    patch = route.request().postDataJSON();
    await route.fulfill({ json: { ...assistantRole, ...(patch as object) } });
  });
  await page.locator("#role-name").fill("Ассистент сообщества");
  await page.locator("#role-position").fill("26");
  await page.locator("#role-hoisted").uncheck();
  await page.locator("#role-save").click();
  await expect(page.locator("[data-select-role]").first()).toHaveAttribute("data-select-role", "qa-human-role");
  await expect(page.locator("#role-save")).toBeDisabled();
  expect(patch).toEqual({ name: "Ассистент сообщества", color: "#5865f2", position: 26, hoisted: false });

  await page.locator('[data-select-role="qa-human-role"]').click();
  await expect(page.locator('[data-role-action="message.write"]')).toBeChecked();
  await expect(page.locator('[data-role-member="qa-user-1"]')).toBeEnabled();
  await expect(page.locator('[data-role-member="assistant"]')).toHaveCount(0);

  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().members = qa.state().members.filter((member: { bot?: string }) => !member.bot);
    qa.render();
  });
  await expect(page.locator('[data-select-role="qa-assistant-role"] .role-count')).toHaveText("0");
});

test("member management and access grant controls exclude the assistant", async ({ page }) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().modal = "members";
    qa.render();
  });
  const bot = page.locator('[data-member="assistant"]');
  await expect(bot).toContainText("Ассистент Cirvo");
  await expect(bot.locator("button, select")).toHaveCount(0);
  await expect(page.locator('[data-member="qa-user-1"] .member-role')).toBeEnabled();

  await page.keyboard.press("Escape");
  await page.locator('[data-member-user="qa-user-1"]').click({ button: "right" });
  await page.locator('[data-member-submenu="roles"]').click();
  await expect(page.locator('[data-role-id="qa-human-role"]')).toBeVisible();
  await expect(page.locator('[data-role-id="qa-assistant-role"]')).toHaveCount(0);
  await page.locator("[data-member-menu-close]").click({ position: { x: 1, y: 100 } });
  await page.locator('[data-member-user="assistant"]').click({ button: "right" });
  const menu = page.locator(".member-context-menu");
  await expect(menu.locator("[data-member-action]")).toHaveCount(1);
  await menu.locator('[data-member-action="profile"]').click();
  const botProfile = page.locator(".user-profile-popup.assistant-profile");
  await expect(botProfile).toBeVisible();
  await expect(botProfile.getByRole("button", { name: "Закрыть" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(botProfile).toHaveCount(0);
  await expect(page.locator('[data-member-user="assistant"]')).toBeFocused();
  await expect(page.locator("[data-member-menu-close]")).toHaveCount(0);

  await page.route("**/api/v1/workspaces/qa-ws/roles", (route) => route.fulfill({ json: { items: [assistantRole, humanRole] } }));
  await page.locator('[data-create-orphan]').click();
  await page.locator("#create-channel-private").check();
  await expect(page.locator('[data-cc-role="qa-human-role"]')).toBeVisible();
  await expect(page.locator('[data-cc-role="qa-assistant-role"]')).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.route("**/api/v1/channels/qa-chat/permissions", (route) => route.fulfill({ json: {
    channelId: "qa-chat", roles: [assistantRole.code, humanRole.code], actions: ["message.write"], overrides: [],
  } }));
  await page.route("**/api/v1/channels/qa-chat/user-permissions", (route) => route.fulfill({ json: {
    channelId: "qa-chat", actions: ["message.write"], overrides: [],
  } }));
  await page.locator('[data-ch-settings="qa-chat"]').click();
  await page.locator('[data-cs-tab="permissions"]').click();
  await expect(page.locator('.perm-select[data-key="assistant"]')).toBeVisible();
  await expect(page.locator('.perm-select[data-key="bot.assistant"]')).toHaveCount(0);
  await expect(page.locator('#cs-user-add option[value="qa-user-1"]')).toHaveCount(1);
  await expect(page.locator('#cs-user-add option[value="assistant"]')).toHaveCount(0);
});
