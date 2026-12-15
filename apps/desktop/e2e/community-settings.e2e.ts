import { expect, test, type Page } from "@playwright/test";

const roles = ["member", "moderator"].map((code, index) => ({
  id: code, code, name: ["Участник", "Модератор"][index],
  position: index + 1, hoisted: false, system: true, color: null,
  memberUserIds: ["qa-user-1"], baseActionMask: ["message.write", "channel.view"],
}));

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", r => r.fulfill({ json: { items: [] } }));
  await page.route("**/workspaces/qa-ws/roles", r => r.fulfill({ json: { items: roles } }));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(10);
    qa.state().categories = [{ id: "qa-category", name: "Общение", position: 1, workspaceId: "qa-ws" }];
    qa.render();
  });
});

async function openWorkspace(page: Page) {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    Object.assign(state.workspaceSettings, {
      workspaceId: "qa-ws", tab: "overview", draftName: state.workspaces[0].name, draftWelcome: "",
    });
    state.modal = "workspaceSettings";
    qa.render();
  });
}

test("channel overview and permissions share a draft, retrying only unfinished requests", async ({ page }) => {
  const overview: unknown[] = [];
  const access: unknown[] = [];
  const channel = await page.evaluate(() => (window as any).__CIRVO_QA__.state().channels[0]);
  await page.route("**/channels/qa-chat", r => {
    const patch = r.request().postDataJSON();
    overview.push(patch);
    return r.fulfill({ json: { ...channel, ...patch } });
  });
  await page.route("**/channels/qa-chat/audience", r => {
    if (r.request().method() === "GET") return r.fulfill({ json: {
      restricted: true, roles: ["member"], members: [], availableRoles: ["member", "moderator"], legacy: false,
    } });
    access.push(r.request().postDataJSON());
    return access.length === 1 ? r.fulfill({ status: 400, json: { error: "retry" } }) : r.fulfill({ status: 204 });
  });
  await page.locator('[data-ch-settings="qa-chat"]').click({ force: true });
  await expect(page.locator("#cs-overview-save")).toBeHidden();
  await page.locator("#cs-nsfw").check();
  await page.locator("#cs-category").selectOption("qa-category");
  await page.locator('[data-reset-changes="cs-overview-save"]').click();
  await expect(page.locator("#cs-nsfw")).not.toBeChecked();
  await expect(page.locator("#cs-category")).toHaveValue("");
  await page.locator("#cs-name").fill("обсуждения");
  await expect(page.locator("#cs-name-preview")).toHaveText("обсуждения");
  await page.locator('[data-cs-tab="permissions"]').click();
  await page.locator('[data-audience-role="moderator"]').check();
  await page.locator(".channel-members input[type=search]").fill("Участник 12");
  await expect(page.locator(".channel-members .settings-check:visible")).toHaveCount(1);
  await page.locator('[data-audience-member="qa-user-12"]').check();
  await page.keyboard.press("Escape");
  await page.locator('.settings-exit-dialog [value="stay"]').click();
  expect(overview).toEqual([]);
  await page.locator("#channel-perm-save").click();
  await expect(page.locator(".community-settings [role=alert]")).toContainText("Уже сохранено");
  await page.locator("#channel-perm-save").click();
  await expect(page.locator("#channel-perm-save")).toBeHidden();
  expect(overview).toEqual([{ name: "обсуждения" }]);
  const policy = { restricted: true, roles: ["member", "moderator"], members: ["qa-user-12"] };
  expect(access).toEqual([policy, policy]);
  await page.locator('[data-cs-tab="overview"]').click();
  await expect(page.locator("#cs-name")).toHaveValue("обсуждения");
  await page.locator("#cs-name").fill("другое");
  await page.locator('[data-cs-tab="delete"]').click();
  await page.locator('.settings-exit-dialog [value="discard"]').click();
  await expect(page.locator("#cs-delete-btn")).toBeVisible();
  expect(overview).toHaveLength(1);
});

test("workspace photo, name and greeting stay local and retry without duplicate uploads", async ({ page }) => {
  const requests: string[] = [];
  await page.route("**/workspaces/qa-ws", r => {
    requests.push("name");
    return r.fulfill({ json: { ...r.request().postDataJSON(), id: "qa-ws" } });
  });
  await page.route("**/workspaces/qa-ws/welcome-channel", r => {
    requests.push("welcome");
    return r.fulfill({ json: { welcomeChannelId: r.request().postDataJSON().channelId } });
  });
  await page.route("**/uploads", r => {
    requests.push("upload");
    return r.fulfill({ json: { id: "local-photo" } });
  });
  await page.route("**/workspaces/qa-ws/avatar", r => {
    const retry = requests.includes("avatar");
    requests.push("avatar");
    return retry ? r.fulfill({ json: { avatarMediaId: r.request().postDataJSON().mediaId } })
      : r.fulfill({ status: 400, json: { error: "retry" } });
  });
  await openWorkspace(page);
  await page.locator("#ws-settings-name").fill("Отменить");
  await page.locator('[data-reset-changes="ws-settings-save"]').click();
  await expect(page.locator("#ws-settings-name")).toHaveValue("Проверка Cirvo");
  await page.locator("#ws-settings-name").fill("Тест");
  await page.locator("#ws-settings-welcome").selectOption("qa-chat");
  const input = page.locator("#ws-settings-avatar-input");
  await input.setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: Buffer.from("invalid") });
  await expect(page.locator(".community-settings [role=alert]")).toBeVisible();
  await input.setInputFiles({
    name: "photo.png", mimeType: "image/png",
    buffer: Buffer.from(await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]), "base64"),
  });
  await expect(page.locator('.ws-settings-avatar [data-profile-local]')).toBeVisible();
  await page.locator('[data-ws-tab="members"]').click();
  expect(requests).toEqual([]);
  await page.locator('.settings-exit-dialog [value="save"]').click();
  await expect(page.locator(".community-settings [role=alert]")).toContainText("Уже сохранено");
  await page.locator("#ws-settings-save").click();
  await expect(page.locator("#ws-settings-save")).toBeHidden();
  expect(requests).toEqual(["name", "welcome", "upload", "avatar", "avatar"]);
  await page.locator('[data-ws-tab="members"]').click();
  await page.locator(".community-members input[type=search]").fill("qa_user_18");
  await expect(page.locator(".community-members tbody tr:visible")).toHaveCount(1);
  await page.locator(".community-members input[type=search]").fill("unknown");
  await expect(page.locator(".community-members .community-empty")).toBeVisible();
});

test("roles handle keyboard selection, reset, and leaving edits on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 720 });
  await openWorkspace(page);
  await page.locator('[data-ws-tab="roles"]').click();
  const role = page.locator("#role-name");
  await page.locator("#role-appearance").press("Enter");
  await role.fill("Изменения");
  await page.locator('[data-role-group="messages"]').click();
  await page.locator('[data-role-action="message.write"]').uncheck();
  await page.locator('[data-select-role="moderator"]').press("Enter");
  await page.locator('.settings-exit-dialog [value="stay"]').click();
  await expect(role).toHaveValue("Изменения");
  await page.locator('[data-reset-changes="role-save"]').click();
  await expect(role).toHaveValue("Участник");
  await expect(page.locator('[data-role-action="message.write"]')).toBeChecked();
  await page.locator('[data-select-role="moderator"]').press("Space");
  await expect(role).toHaveValue("Модератор");
  await role.fill("Другие изменения");
  await page.locator('[data-ws-tab="overview"]').click();
  await page.locator('.settings-exit-dialog [value="discard"]').click();
  await expect(page.locator("#ws-settings-name")).toBeVisible();
  expect(await page.locator(".community-settings").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("category rules switch between roles without resetting unsaved grants", async ({ page }) => {
  const data = { roles: ["member", "moderator"], actions: ["channel.view", "message.write"], overrides: [] };
  let saved: unknown;
  await page.route("**/categories/qa-category/permissions", r => {
    if (r.request().method() === "GET") return r.fulfill({ json: data });
    const body = r.request().postDataJSON();
    saved = body.overrides;
    return r.fulfill({ json: { ...data, ...body } });
  });
  await page.evaluate(() => (window as any).__CIRVO_QA__.permissions.openCategoryPermissions("qa-category"));
  const grant = page.locator('[data-action="channel.view"][value="grant"]');
  await grant.locator("..").click();
  await page.locator("#category-policy-role").selectOption("moderator");
  await expect(grant).not.toBeChecked();
  await page.locator('[data-action="message.write"][value="deny"]').locator("..").click();
  await page.locator("#category-policy-role").selectOption("member");
  await expect(grant).toBeChecked();
  await page.locator("#cat-perm-save").click();
  await expect(page.locator("#cat-perm-save")).toBeHidden();
  expect(saved).toEqual([
    { roleCode: "member", granted: ["channel.view"], denied: [] },
    { roleCode: "moderator", granted: [], denied: ["message.write"] },
  ]);
});

test("refreshing permissions keeps the staged workspace photo and name while access is being rechecked", async ({ page }) => {
  const snapshot = await page.evaluate(() => {
    const s = (window as any).__CIRVO_QA__.state();
    return { workspace: s.workspaces[0], channels: s.channels };
  });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/workspaces/qa-ws", r => r.fulfill({ json: snapshot.workspace }));
  await page.route("**/workspaces/qa-ws/channels", r => r.fulfill({ json: { items: snapshot.channels } }));
  await page.route("**/workspaces/qa-ws/capabilities", async r => {
    await gate;
    await r.fulfill({ json: { actions: ["workspace.update"] } });
  });

  await openWorkspace(page);
  await page.locator("#ws-settings-name").fill("Workspace draft");
  await page.locator("#ws-settings-avatar-input").setInputFiles({
    name: "photo.png", mimeType: "image/png",
    buffer: Buffer.from(await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]), "base64"),
  });
  const photo = page.locator(".ws-settings-avatar [data-profile-local]");
  await expect(photo).toBeVisible();
  try {
    await page.evaluate(() => (window as any).__CIRVO_QA__.event({ event: "permissions.updated", workspaceId: "qa-ws" }));
    await expect(page.locator("#ws-settings-name")).toHaveCount(0);
  } finally { release(); }
  await expect(page.locator("#ws-settings-name")).toHaveValue("Workspace draft");
  await expect(photo).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-exit-dialog [value=stay]")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(photo).toBeVisible();
});

test("a failed role save remains recoverable after a user starts editing the next role", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const writes: string[] = [];
  await page.route("**/workspaces/qa-ws/roles/member", async route => {
    const body = route.request().postDataJSON();
    writes.push(body.name);
    await gate;
    if (writes.length === 1) return route.fulfill({ status: 400, json: { error: "retry" } });
    return route.fulfill({ json: { ...roles[0], ...body } });
  });
  await openWorkspace(page);
  await page.locator('[data-ws-tab="roles"]').press("Enter");
  await page.locator("#role-appearance").press("Space");
  const input = page.locator("#role-name");
  await input.fill("Keep the first draft");
  await page.locator("#role-save").press("Space");
  try {
    await page.locator('[data-select-role="moderator"]').press("Enter");
    await input.fill("Keep the second draft");
  } finally { release(); }
  await expect(page.locator(".roles-error")).toBeVisible();
  await expect(input).toHaveValue("Keep the second draft");
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-exit-dialog [value=stay]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-exit-dialog")).toHaveCount(0);
  await expect(input).toHaveValue("Keep the second draft");
  await page.keyboard.press("Escape");
  await page.locator(".settings-exit-dialog [value=discard]").press("Enter");
  await expect(input).toHaveValue("Keep the first draft");
  await expect(page.locator(".roles-error")).toBeVisible();
  await expect(page.locator("#role-save")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#role-save")).toBeHidden();
  expect(writes).toEqual(["Keep the first draft", "Keep the first draft"]);
});

test("long names do not push actions outside a narrow light English workspace", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.addInitScript(() => {
    localStorage.setItem("cirvo:locale", "en");
    localStorage.setItem("cirvo:appearance", JSON.stringify({ theme: "light" }));
  });
  await page.reload();
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  const name = "W".repeat(64);
  await page.evaluate(label => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    qa.state().workspaces[0].name = label;
    qa.state().channels[0].name = label;
    qa.render();
  }, name);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.locator('[data-ch-settings="qa-chat"]').click({ force: true });
  const title = page.locator(".community-settings .community-title-name");
  await expect(title).toHaveText(name);
  await expect(title).toHaveAttribute("data-tooltip", name);
  expect(await title.evaluate(el => el.clientHeight)).toBeLessThan(30);
  await expect(page.locator(".channel-settings-modal .modal-close-btn")).toBeInViewport({ ratio: 1 });
  await page.locator("#cs-name").fill("Community");
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-exit-dialog [value=stay]")).toHaveText("Stay");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator(".channel-settings-modal")).toHaveCount(0);
  await openWorkspace(page);
  await page.locator('[data-ws-tab="delete"]').press("Enter");
  await expect(page.locator(".management-confirm .cc-field-label")).toContainText(name);
  await expect(page.locator("#ws-settings-delete-btn")).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#ws-settings-delete-btn")).toBeDisabled();
  expect(await page.locator(".ws-settings-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("channel invites retain channel scope, and revocation requires confirmation", async ({ page }) => {
  const requests: unknown[] = [];
  await page.route("**/workspaces/qa-ws/invites", r => {
    if (r.request().method() === "GET") return r.fulfill({ json: { items: [] } });
    const body = r.request().postDataJSON();
    requests.push(body);
    return r.fulfill({ json: { ...body, id: "invite-id", code: "EXAMPLE", usedCount: 0 } });
  });
  await page.route("**/invites/invite-id", r => {
    requests.push(r.request().method());
    return r.fulfill({ status: 204 });
  });
  await page.locator('[data-ch-settings="qa-chat"]').click({ force: true });
  await page.locator('[data-cs-tab="invites"]').click();
  await page.locator('.new-invite [name="maxUses"]').fill("3");
  await page.locator(".new-invite button[type=submit]").click();
  await expect(page.locator(".invite-code")).toHaveText("EXAMPLE");
  await page.locator(".invite-revoke").click();
  await page.locator(".dlg-cancel").click();
  await expect(page.locator(".invite-code")).toBeVisible();
  expect(requests).toEqual([{ maxUses: 3, channelId: "qa-chat" }]);
  await page.locator(".invite-revoke").click();
  await page.locator(".dlg-confirm").click();
  await expect(page.locator(".invite-code")).toHaveCount(0);
  expect(requests[1]).toBe("DELETE");
});

test("creating a private channel keeps the chosen category, roles and name after cancellation", async ({ page }) => {
  const requests: unknown[] = [];
  await page.route("**/workspaces/qa-ws/channels", r => {
    const body = r.request().postDataJSON();
    requests.push(body);
    return r.fulfill({ json: { ...body, id: "created-channel", workspaceId: "qa-ws", position: 2 } });
  });
  await page.route("**/channels/created-channel/permissions", r => {
    requests.push(r.request().postDataJSON());
    return r.fulfill({ status: 204 });
  });
  await page.locator('[data-create-orphan="1"]').click({ force: true });
  await page.locator("#create-channel-category").selectOption("qa-category");
  await page.locator("#create-channel-private").check();
  await page.locator('[data-cc-role="moderator"]').check();
  const roleRow = page.locator('[data-cc-role="moderator"]').locator("..");
  await expect(roleRow).toHaveCSS("flex-direction", "row");
  await page.locator("#create-channel-name").fill("Вечерние встречи");
  await page.locator(".cc-modal .modal-close-btn").click();
  await page.locator('.settings-exit-dialog [value="stay"]').click();
  await expect(page.locator('[data-cc-role="moderator"]')).toBeChecked();
  await expect(page.locator("#create-channel-category")).toHaveValue("qa-category");
  expect(requests).toEqual([]);
  await page.locator("#create-channel-submit").click();
  await expect(page.locator(".cc-modal")).toHaveCount(0);
  expect(requests).toEqual([
    { kind: "text", name: "Вечерние встречи", categoryId: "qa-category", isPrivate: true },
    { overrides: [{ roleCode: "moderator", granted: ["channel.view"], denied: [] }] },
  ]);
});

test("compact management navigation keeps drafts and both exit actions accessible", async ({ page }) => {
  await page.setViewportSize({width: 420, height: 690});
  await openWorkspace(page);
  const nav = page.locator(".ws-settings-tabs");
  const current = nav.locator('[aria-current="page"]');
  await expect(current).toHaveAttribute("data-ws-tab", "overview");
  await expect(page.getByRole("combobox", {name: "Канал приветствия"})).toBeVisible();
  await page.locator("#ws-settings-name").fill("Тест");
  await current.press("ArrowRight");
  await page.locator('.settings-exit-dialog [value="stay"]').click();
  await expect(page.locator("#ws-settings-name")).toHaveValue("Тест");
  await expect(page.locator("#ws-settings-save")).toBeInViewport({ratio: 1});
  await page.locator('[data-reset-changes="ws-settings-save"]').click();
  await current.press("ArrowDown");
  await expect(current).toHaveAttribute("data-ws-tab", "roles");
  await page.locator("#role-appearance").click();
  await page.locator("#role-name").fill("Мои права");
  await expect(page.locator("#role-save")).toBeInViewport({ratio: 1});
  await page.locator('[data-reset-changes="role-save"]').click();
  await current.press("ArrowRight");
  await expect(current).toHaveAttribute("data-ws-tab", "members");
  const search = page.locator(".community-members input[type=search]");
  await search.fill("qa_user_2");
  await expect(page.locator(".community-members tbody tr:visible")).toHaveCount(1);
  await expect(page.locator(".management-count")).toHaveText("1");
  await search.fill("Модератор");
  await expect(page.locator(".community-empty")).toBeVisible();
  await expect(page.locator(".management-count")).toHaveText("0");
  await current.press("End");
  await expect(current).toHaveAttribute("data-ws-tab", "invites");
  await expect(nav.getByRole("button", {name: "Удалить сервер"})).toHaveCount(0);
  await current.press("Home");
  await expect(page.locator("#ws-settings-name")).not.toHaveValue("Тест");
  await page.locator('[data-ws-tab="delete"]').click();
  await expect(page.locator("#ws-settings-delete-btn")).toBeDisabled();
  await page.locator("[data-cancel-removal]").click();
  await expect(current).toHaveAttribute("data-ws-tab", "overview");
  await page.locator(".ws-settings-modal .modal-close-btn").click();

  await page.locator('[data-ch-settings="qa-voice"]').click({force: true});
  await page.locator("#cs-name").fill("Новая комната");
  await current.press("ArrowLeft");
  await expect(current).toHaveAttribute("data-cs-tab", "invites");
  await current.press("Home");
  await page.locator('[data-cs-tab="delete"]').click();
  await page.locator('.settings-exit-dialog [value="stay"]').click();
  await expect(page.locator("#cs-name")).toHaveValue("Новая комната");
  await expect(page.locator("#cs-overview-save")).toBeInViewport({ratio: 1});
  expect(await page.locator(".ws-settings-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
});

test("illustrated management panels isolate chat even at minimum opacity", async ({page}) => {
  await page.setViewportSize({width: 1280, height: 800});
  await page.addInitScript(() => localStorage.setItem("cirvo:appearance", JSON.stringify({
    theme: "horizon", panelOpacity: 0, menuOpacity: 0, useThemeWallpaper: true,
  })));
  await page.reload();
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(2));
  await openWorkspace(page);
  for (const selector of [".ws-settings-modal", ".channel-settings-modal"]) {
    if (selector === ".channel-settings-modal") await page.locator('[data-ch-settings="qa-voice"]').click({force: true});
    const panel = page.locator(selector);
    await expect(panel).toBeVisible();
    const surface = await panel.evaluate(el => {
      const style = getComputedStyle(el);
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.fillStyle = style.backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      const body = el.querySelector(".ws-settings-body")!;
      return { opaque: ctx.getImageData(0, 0, 1, 1).data[3] === 255, themed: style.backgroundImage !== "none",
        widthFits: body.clientWidth === body.scrollWidth, heightFits: body.clientHeight === body.scrollHeight };
    });
    expect(surface).toEqual({opaque: true, themed: true, widthFits: true, heightFits: true});
    await panel.locator(".modal-close-btn").click();
  }
});

test("management keeps the same still when a GIF pauses for sharing and resumes", async ({ page }) => {
  await page.evaluate(async () => {
    const appearance = "/src/app/appearance.ts", wallpaper = "/src/app/wallpaper.ts";
    (await import(appearance)).updateAppearance({ theme: "dark", useThemeWallpaper: false });
    const data = atob("R0lGODlhDAAIAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAADAAIAAAIEgABCBxIsKDBgwgTKlzIsGHBgAAh+QQBDAABACwAAAAADAAIAIEAAP8AAAAAAAAAAAAIEgABCBxIsKDBgwgTKlzIsGHBgAA7");
    const bytes = Uint8Array.from(data, c => c.charCodeAt(0));
    await (await import(wallpaper)).setWallpaper(new File([bytes], "wallpaper.gif", { type: "image/gif" }));
  });
  await expect(page.locator("#cirvo-wallpaper img")).toBeAttached();
  await openWorkspace(page);
  const frame = page.locator(".management-dialog > .management-wallpaper");
  await expect(frame).toBeVisible();
  const result = await frame.evaluate(async (canvas: HTMLCanvasElement) => {
    const changed: string[] = [];
    const observer = new MutationObserver(list => changed.push(...list.map(r => r.attributeName!)));
    observer.observe(canvas, { attributes: true, attributeFilter: ["width", "height", "hidden"] });
    const src = "/src/app/wallpaper.ts";
    const { refreshWallpaper } = await import(src);
    const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
    const source = () => document.querySelector("#cirvo-wallpaper")?.firstElementChild?.tagName;
    refreshWallpaper(true);
    await tick();
    const paused = source();
    (window as any).__CIRVO_QA__.render();
    refreshWallpaper(false);
    await tick();
    observer.disconnect();
    return { connected: canvas.isConnected, paused, source: source(), changed };
  });
  expect(result).toEqual({ connected: true, paused: "CANVAS", source: "IMG", changed: [] });
});

test("a personal wallpaper follows both editors and remains visible across pages", async ({page}) => {
  await page.evaluate(async () => {
    const appearance = "/src/app/appearance.ts", wallpaper = "/src/app/wallpaper.ts";
    (await import(appearance)).updateAppearance({theme: "dark", panelOpacity: 25, useThemeWallpaper: false});
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#132841";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(240, 0, 80, 180);
    const png = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
    await (await import(wallpaper)).setWallpaper(new File([png], "background.png", {type: "image/png"}));
  });
  await expect(page.locator("#cirvo-wallpaper img")).toBeAttached();
  await openWorkspace(page);
  const frame = page.locator(".management-dialog > canvas.management-wallpaper");
  await expect(frame).toBeVisible();
  await expect(page.locator(".management-dialog .management-date")).toBeVisible();
  await expect(page.locator(".management-overview .management-context bdi")).toHaveText("Тестировщик");
  await page.locator('[data-ws-tab="roles"]').click();
  await page.locator("#role-appearance").click();
  await page.locator("#role-name").fill("Тестовая роль");
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(frame).toBeVisible();
  await expect(page.locator("#role-name")).toHaveValue("Тестовая роль");
  await page.locator('[data-reset-changes="role-save"]').click();
  await page.locator(".ws-settings-modal .modal-close-btn").click();
  await page.locator('[data-ch-settings="qa-voice"]').click({force: true});
  await expect(frame).toBeVisible();
  await expect(page.locator(".management-overview .management-context")).toContainText("Голосовой канал");
  expect(await frame.evaluate((el: HTMLCanvasElement) => el.getContext("2d")!.getImageData(5, 5, 1, 1).data[3])).toBe(255);
  await expect(page.locator(".management-dialog :is(video, img)")).toHaveCount(0);
});

test("role editing distinguishes protected rights and constrains long labels", async ({page}) => {
  const name = "X".repeat(64);
  const protectedRoles = [
    { ...roles[1], code: "owner", id: "owner", name: "Owner", position: 1000, baseActionMask: ["role.manage"] },
    { ...roles[0], code: "admin", id: "admin", name: "Admin", position: 100, memberUserIds: ["qa-me"] },
    { ...roles[0], code: "custom", id: "custom", name, system: false, position: 1 },
  ];
  await page.route("**/workspaces/qa-ws/roles", r => r.fulfill({ json: {items: protectedRoles} }));
  await page.evaluate(longName => {
    const qa = (window as any).__CIRVO_QA__;
    const state = qa.state();
    Object.assign(state.workspaces[0], {role: "admin", ownerId: "qa-user-1", name: longName});
    Object.assign(state.members[1], {displayName: longName, username: longName});
    qa.render();
  }, name);
  await openWorkspace(page);
  await page.locator('[data-ws-tab="roles"]').click();
  await page.locator("#role-appearance").click();
  await expect(page.locator("#role-name")).toBeDisabled();
  await expect(page.locator('[data-role-action="role.manage"]')).toHaveCount(0);
  await expect(page.locator('[data-role-locked="role.manage"] .ws-role-protected')).toHaveText("Всегда включено");
  await expect(page.locator(".roles-detail-header .role-lock")).toBeVisible();
  await page.locator('[data-select-role="custom"]').click();
  await expect(page.locator("#role-name")).toBeEnabled();
  await page.locator('[data-role-group="channels"]').click();
  await expect(page.locator('[data-role-action="channel.view"]')).toBeEnabled();
  await page.locator('[data-role-group="voice"]').click();
  await expect(page.locator('[data-role-action="voice.move_members"]')).toBeDisabled();
  await expect(page.locator('[data-select-role="custom"] .role-name')).toHaveAttribute("data-tooltip", name);
  for (const width of [1280, 420, 320]) {
    await page.setViewportSize({width, height: 720});
    const overflow = await page.locator(".ws-settings-body,.roles-modal-body,.roles-detail,.role-editor-fields,.role-permission-fields")
      .evaluateAll(rows => rows.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    expect(overflow).toEqual([]);
  }
  await page.locator('[data-ws-tab="members"]').click();
  const member = page.locator('[data-member="qa-user-1"]');
  await expect(member.locator(".member-name")).toHaveAttribute("data-tooltip", name);
  expect(await member.locator(".member-name").evaluate(el => el.clientHeight)).toBeLessThan(30);
});
