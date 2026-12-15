import { expect, test } from "@playwright/test";

test("English labels are used throughout settings and in audit entries and exports", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cirvo:locale", "en"));
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(2));

  await page.locator('[data-ch-settings="qa-chat"]').click({ force: true });
  const channel = page.locator(".channel-settings-modal");
  await expect(channel.locator("[data-cs-tab]")).toHaveText(["Overview", "Permissions", "Invites", "Delete channel"]);
  await expect(channel.locator("#cs-topic")).toHaveAttribute("placeholder", "What is this channel about?");
  await expect(channel.locator("#cs-slowmode option").last()).toHaveText("1 hour");
  await expect(channel.locator("#cs-title .community-title-name")).toHaveText("общий");
  await expect(channel.locator(".management-tabs [aria-current=page]")).toHaveText("Overview");
  await expect(channel.locator(".management-overview")).toContainText("Text channel");

  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    state.admin.settings = { registrationOpen: true, canManageBots: true };
    state.modal = "admin";
    qa.render();
  });
  const admin = page.locator(".admin-modal");
  await expect(admin.locator("[data-admin-tab]")).toHaveText(["Settings", "Users", "Metrics", "Bots"]);
  await expect(admin.getByText("Message retention (days)")).toBeVisible();
  await expect(admin.getByText("Open registration")).toBeVisible();

  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    state.modal = "audit";
    state.auditLoading = false;
    state.auditEntries = [{
      id: "qa-entry", createdAt: "2026-01-01T10:00:00Z", action: "message.deleted",
      targetType: "message", targetId: "qa-message-0", channelId: "qa-chat",
    }];
    qa.render();
  });
  const audit = page.locator(".audit-modal");
  await expect(audit.locator(".audit-verb")).toHaveText("deleted a message");
  await expect(audit.locator(".audit-target")).toHaveText("in #общий");
  await expect(audit.locator("#audit-filter-action option").first()).toHaveText("All events");
  await expect(audit.locator('#audit-filter-action option[value="voice.moderation_updated"]')).toHaveText("updated a member’s voice moderation settings");
  const downloadPromise = page.waitForEvent("download");
  await audit.getByRole("button", { name: "Export CSV", exact: true }).click();
  const stream = await (await downloadPromise).createReadStream();
  let csv = "";
  for await (const chunk of stream!) csv += chunk.toString();
  expect(csv).toContain('"Date (ISO)","Author","Action","Object type","Object ID"');
  expect(csv).toContain('"system","deleted a message"');
});
