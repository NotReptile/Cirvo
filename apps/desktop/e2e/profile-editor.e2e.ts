import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(5));
});

async function open(page: Page) {
  await page.locator("#open-profile").click();
  await expect(page.locator("#profile-display-input")).toBeVisible();
  await expect(page.locator(".profile-edit-bar")).toBeHidden();
}

test("one draft previews all surfaces and retries only the unfinished profile and media operations", async ({ page }) => {
  const calls: string[] = [];
  let changes: Record<string, string> = {};
  await page.route("**/api/v1/users/me", route => {
    if (route.request().method() !== "PUT") return route.fallback();
    calls.push("fields");
    changes = route.request().postDataJSON();
    return route.fulfill({ json: changes });
  });
  await page.route("**/api/v1/uploads", route => {
    calls.push("upload");
    return route.fulfill({ json: { id: "local-banner" } });
  });
  await page.route("**/api/v1/users/me/banner", route => {
    const retry = calls.includes("banner");
    calls.push("banner");
    return retry ? route.fulfill({ json: { bannerMediaId: "local-banner" } })
      : route.fulfill({ status: 500, json: { code: "INTERNAL" } });
  });
  await page.route("**/api/v1/users/me/widgets", route => {
    calls.push("links");
    return route.fulfill({ json: { items: route.request().postDataJSON().widgets } });
  });
  await open(page);
  await page.locator("#profile-display-input").fill("Луна");
  await page.locator("#profile-bio-input").fill("Готова к **старту**");
  for (const selector of [".user-profile-name", ".profile-message-card-preview", ".profile-member-preview"]) {
    await expect(page.locator(".profile-editor").locator(selector)).toContainText("Луна");
  }
  await expect(page.locator("#profile-editor-preview strong")).toHaveText("старту");
  const chooser = page.waitForEvent("filechooser");
  await page.locator(".profile-edit-banner").click();
  await (await chooser).setFiles({
    name: "test.png", mimeType: "image/png",
    buffer: Buffer.from(await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]), "base64"),
  });
  await expect(page.locator('[data-profile-local="banner"]')).toBeVisible();
  await page.locator('[data-style-preset="reef"]').click();
  await page.locator('[data-open-catalog="message-card"]').click();
  await page.locator('.style-choice:has([value="paper"])').click();
  await expect(page.locator(".profile-message-card-preview .message-card-paper")).toBeVisible();
  await page.locator("[data-catalog-back]").click();
  await page.locator("#pw-add").click();
  await page.locator('[data-widget-label="0"]').fill("Лунная станция");
  await page.locator('[data-widget-url="0"]').fill("https://example.com");
  expect(calls).toEqual([]);
  await page.locator('[data-settings-tab="language"]').click();
  await page.locator('.settings-exit-dialog [value="save"]').click();
  await expect(page.locator(".profile-edit-status[role=alert]")).toContainText("Уже сохранено");
  await expect(page.locator(".profile-edit-status")).toContainText("Баннер");
  await expect(page.locator(".profile-edit-status")).toContainText("Виджеты профиля");
  await expect(page.locator(".profile-save-feedback")).toBeEmpty();
  await expect(page.locator("#profile-display-input")).toHaveValue("Луна");
  await expect(page.locator('[data-profile-local="banner"]')).toBeVisible();
  await expect(page.locator('[data-widget-label="0"]')).toHaveValue("Лунная станция");
  expect(calls).toEqual(["fields", "upload", "banner"]);
  expect(changes).toMatchObject({
    displayName: "Луна", bio: "Готова к **старту**", avatarDecoration: "neon",
    profileEffect: "pulse", messageCard: "paper",
  });
  await page.locator("#profile-save").click();
  await expect(page.locator(".profile-edit-bar")).toBeHidden();
  await expect(page.locator(".profile-save-feedback")).toHaveText("Профиль сохранён");
  expect(calls).toEqual(["fields", "upload", "banner", "banner", "links"]);
  await page.locator(".settings-close").click();
  await open(page);
  await expect(page.locator("#profile-display-input")).toHaveValue("Луна");
  await expect(page.locator("#profile-editor-preview [data-banner-media]")).toHaveAttribute("data-banner-media", "local-banner");
});

test("profile changes survive Escape, dialog cancellation and catalog return, including keyboard navigation", async ({ page }) => {
  await open(page);
  const input = page.locator("#profile-display-input");
  const original = await input.inputValue();
  await input.fill("Полюс");
  await page.locator('[data-open-catalog="decoration"]').click();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-open-catalog="decoration"]')).toBeFocused();
  await expect(input).toHaveValue("Полюс");
  const dialog = page.locator(".settings-exit-dialog");
  await page.keyboard.press("Escape");
  await expect(dialog.locator("[value=stay]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(input).toHaveValue("Полюс");
  await page.locator(".settings-close").click();
  await dialog.locator("[value=stay]").click();
  await input.fill(original);
  await expect(page.locator(".profile-edit-bar")).toBeHidden();
  await input.fill("Полюс");
  await page.locator("#settings-search").fill("webcam");
  await page.locator("#settings-search").press("Enter");
  await dialog.locator("[value=discard]").click();
  await expect(page.locator('[data-voice-page="camera"]')).toBeVisible();
  await page.locator(".settings-nav [data-settings-tab=profile]").click();
  await expect(input).toHaveValue(original);
  await expect(page.locator(".profile-edit-bar")).toBeHidden();
  expect(await page.locator(".settings-content-body").evaluate(el => el.scrollTop)).toBe(0);
});

test("UTF-8 limits and invalid links focus the right field before any request", async ({ page }) => {
  let writes = 0;
  page.on("request", r => { if (r.method() === "PUT") writes++; });
  await open(page);
  const bio = page.locator("#profile-bio-input");
  await bio.fill("я".repeat(301));
  await page.locator("#profile-save").click();
  await expect(bio).toBeFocused();
  await expect(bio).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#profile-bio-remaining")).toContainText("602");
  await bio.fill("Хорошего дня");
  await expect(bio).not.toHaveAttribute("aria-invalid", "true");
  await page.locator("#pw-add").click();
  await page.locator("[data-widget-label]").fill("Ссылка");
  await page.locator("[data-widget-url]").fill("file:///example");
  await page.locator("#profile-save").click();
  await expect(page.locator("[data-widget-url]")).toBeFocused();
  await page.locator("#profile-reset").click();
  await expect(page.locator(".profile-edit-bar")).toBeHidden();
  await expect(bio).toHaveValue("");
  await expect(page.locator("[data-widget-url]")).toHaveCount(0);
  expect(writes).toBe(0);
});

test("profile remains editable after a failed link read and never overwrites unknown links", async ({ page }) => {
  let attempts = 0;
  let writes = 0;
  await page.route("**/api/v1/users/*/widgets", route => {
    if (route.request().method() === "PUT") writes++;
    return ++attempts === 1 ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { items: [{ label: "Станция", url: "https://example.org", kind: "link" }] } });
  });
  await open(page);
  await expect(page.locator("#pw-retry")).toBeVisible();
  await page.locator("#profile-display-input").fill("Луна");
  await page.locator("#profile-save").click();
  await expect(page.locator(".profile-save-feedback")).toHaveText("Профиль сохранён");
  expect(writes).toBe(0);
  await page.locator("#pw-retry").click();
  await expect(page.locator("[data-widget-label]")).toHaveValue("Станция");
  await expect(page.locator(".profile-edit-bar")).toBeHidden();
});

test("credentials and active sessions are isolated on the account tab", async ({ page }) => {
  const stamp = "2026-10-10T12:00:00Z";
  await page.route("**/api/v1/users/me/sessions", route => route.fulfill({ json: { items: [
    { id: "self", current: true, deviceLabel: "Cirvo", createdAt: stamp, lastSeenAt: stamp },
    { id: "away", current: false, deviceLabel: "Test", createdAt: stamp, lastSeenAt: stamp },
  ] } }));
  await open(page);
  await expect(page.locator(".account-fields, .sessions-list")).toHaveCount(0);
  await page.locator("[data-settings-tab=account]").click();
  await expect(page.locator(".account-fields")).toBeVisible();
  await expect(page.locator(".sessions-item")).toHaveCount(2);
  await expect(page.locator(".sessions-item.current .session-revoke")).toHaveCount(0);
  await expect(page.locator(".session-revoke")).toHaveAttribute("data-session-id", "away");
  await page.locator("[data-profile-edit=password]").click();
  await expect(page.locator("#profile-pw-current")).toBeFocused();
  await page.locator("#profile-pw-save").click();
  await expect(page.locator(".profile-field-editing .modal-error")).toBeVisible();
  await page.locator(".settings-nav [data-settings-tab=profile]").click();
  await page.locator("[data-settings-tab=account]").click();
  await expect(page.locator("#profile-pw-current")).toHaveCount(0);
});

test("the public editor stacks at narrow widths, uses the entire second row and keeps actions visible", async ({ page }) => {
  await open(page);
  await expect(page.locator(".style-preset")).toHaveCount(6);
  await page.locator("#profile-display-input").fill("Луна");
  for (const width of [1440, 1280, 1060, 800]) {
    await page.setViewportSize({ width, height: 730 });
    const dimensions = await page.locator(".settings-content-body").evaluate(el => {
      const box = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
      return {
        overflow: el.scrollWidth - el.clientWidth,
        oneColumn: box(".profile-public-fields").y > box(".profile-editor-preview").bottom,
        secondRow: box(".profile-style-section").width,
        firstRow: box(".profile-editor-identity").width,
      };
    });
    expect(dimensions.overflow).toBeLessThanOrEqual(1);
    expect(dimensions.secondRow).toBeCloseTo(dimensions.firstRow, 0);
    if (width >= 1280) expect(dimensions.oneColumn).toBe(false);
    if (width === 800) expect(dimensions.oneColumn).toBe(true);
    await expect(page.locator("#profile-save")).toBeInViewport({ ratio: 1 });
  }
});

test("all ten collections preview, save independent components and leave the app theme untouched", async ({ page }) => {
  const saved: any[] = [];
  await page.route("**/api/v1/users/me", route => {
    if (route.request().method() !== "PUT") return route.fallback();
    const update = route.request().postDataJSON();
    saved.push(update);
    return route.fulfill({ json: update });
  });
  await open(page);
  const theme = await page.locator("html").getAttribute("data-theme");
  await page.locator('[data-open-catalog="styles"]').click();
  await expect(page.locator("[data-catalog-back]")).toBeFocused();
  await expect(page.locator(".collection-tile")).toHaveCount(16);
  for (const id of ["horizon", "singularity", "depth", "sakura", "storm", "cyberpunk", "obsidian", "emerald", "cassette", "moonlight"]) {
    const tile = page.locator(`[data-style-preset="${id}"]`);
    await tile.click();
    await expect(tile).toHaveAttribute("aria-pressed", "true");
    const peek = page.locator(".profile-editor-preview");
    const frame = peek.locator(`.user-profile-avatar.avatar-deco-${id}`);
    const effect = peek.locator(`.profile-effect-${id}`);
    const card = peek.locator(`.message-card-${id}`);
    expect(await frame.evaluate(el => getComputedStyle(el, "::after").backgroundImage)).not.toBe("none");
    expect(await effect.evaluate(el => getComputedStyle(el, "::before").backgroundImage)).not.toBe("none");
    expect(await card.evaluate(el => getComputedStyle(el).boxShadow)).not.toBe("none");
    expect(await card.evaluate(el => getComputedStyle(el).animationName)).toBe("none");
  }
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-open-catalog="styles"]')).toBeFocused();
  await expect(page.locator('[data-style-preset="moonlight"]')).toHaveAttribute("aria-pressed", "true");
  for (const [kind, id] of [["decoration", "emerald"], ["effect", "sakura"], ["message-card", "cyberpunk"]]) {
    await page.locator(`[data-open-catalog="${kind}"]`).click();
    await expect(page.locator(".style-choice input")).toHaveCount(kind === "decoration" ? 16 : 15);
    await page.locator(`.style-choice:has(input[value="${id}"])`).click();
    await expect(page.locator(".profile-catalog")).toBeVisible();
    await page.locator("[data-catalog-back]").click();
  }
  expect(saved).toHaveLength(0);
  await page.locator("#profile-save").click();
  await expect(page.locator("#profile-save")).toBeHidden();
  expect(saved).toMatchObject([{ avatarDecoration: "emerald", profileEffect: "sakura", messageCard: "cyberpunk" }]);
  expect(await page.locator("html").getAttribute("data-theme")).toEqual(theme);
  await expect(page.locator("#profile-editor-preview .avatar-deco-emerald")).toBeVisible();
  await expect(page.locator("#profile-editor-preview .profile-effect-sakura")).toBeVisible();
  await expect(page.locator(".profile-message-card-preview .message-card-cyberpunk")).toBeVisible();
});

test("collection banner motion runs only on demand and respects reduced motion", async ({ page }) => {
  await open(page);
  await page.locator('[data-open-catalog="styles"]').click();
  const tile = page.locator('[data-style-preset="horizon"]');
  const effect = tile.locator(".profile-effect");
  const animation = () => effect.evaluate(el => getComputedStyle(el, "::before").animationName);
  await tile.hover();
  await expect.poll(animation).toBe("profile-sunset");
  await page.locator("[data-catalog-back]").hover();
  await expect.poll(animation).toBe("none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await tile.hover();
  await expect.poll(animation).toBe("none");
});

test("keyboard users can browse the entire catalog and return without losing their draft", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().me.displayName = "M".repeat(64);
    qa.state().me.bio = "B".repeat(600);
    qa.render();
  });
  await open(page);
  const input = page.locator("#profile-display-input");
  await input.fill("W".repeat(64));
  const readable = () => input.evaluate(field =>
    field.getBoundingClientRect().bottom <= document.querySelector(".profile-edit-bar")!.getBoundingClientRect().top);
  await expect.poll(readable).toBe(true);
  for (const kind of ["effect", "decoration", "message-card"]) {
    const link = page.locator(`[data-open-catalog="${kind}"]`);
    await link.press("Enter");
    const options = page.locator(".profile-catalog .style-choice input");
    await options.first().focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await expect(options.nth(2)).toBeFocused();
    await expect(options.nth(2)).toBeChecked();
    await page.keyboard.press("End");
    await expect(options.last()).toBeChecked();
    const id = await options.last().inputValue();
    await page.keyboard.press(kind === "decoration" ? "Space" : "Enter");
    await expect(options.last()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(link).toBeFocused();
    await expect(page.locator(`input[name="ps-${kind}"]:checked`)).toHaveValue(id);
    await expect(input).toHaveValue("W".repeat(64));
  }
  await page.keyboard.press("Escape");
  await expect(page.locator(".settings-exit-dialog [value=stay]")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".settings-exit-dialog")).toHaveCount(0);
  await expect(input).toHaveValue("W".repeat(64));
});

test("a photo keeps its source while a style frames the banner and can be removed within the same draft", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/v1/media/profile-cover", route => {
    requests++;
    return route.fulfill({ contentType: "image/png", body: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/l8AAAAASUVORK5CYII=", "base64") });
  });
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    Object.assign(qa.state().me, { bannerMediaId: "profile-cover", callCard: "depth" });
    qa.render();
  });
  await open(page);
  await page.locator("#profile-display-input").fill("Полюс");
  await page.locator('[data-open-catalog="styles"]').click();
  const banner = page.locator("#profile-editor-preview .user-profile-banner");
  await expect(banner).toHaveAttribute("data-banner-loaded", "profile-cover");
  const source = await banner.evaluate(el => getComputedStyle(el).backgroundImage);
  let edge = "none";
  for (const id of ["singularity", "sakura", "emerald"]) {
    await page.locator(`[data-style-preset="${id}"]`).click();
    await expect(banner).toHaveCSS("background-image", source);
    await expect(banner).toHaveCSS("background-size", "cover");
    const next = await banner.evaluate(el => getComputedStyle(el, "::after").backgroundImage);
    expect(next).not.toBe("none");
    expect(next).not.toBe(edge);
    edge = next;
    await expect(page.locator(".user-profile-card[data-profile-tone]")).toBeVisible();
  }
  await page.locator("[data-clear-style]").click();
  await expect(banner).toHaveCSS("background-image", source);
  await expect(banner.locator(".profile-effect")).toHaveCount(0);
  await expect(page.locator(".user-profile-card[data-profile-tone]")).toHaveCount(0);
  await expect(page.locator("[data-clear-style]")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("#profile-display-input")).toHaveValue("Полюс");
  await expect(page.locator('.profile-call-preview [data-call-card="depth"]')).toBeVisible();
  expect(requests).toBe(1);
});

test("all nine quick cards and catalog links share dimensions with long labels and no overflow", async ({ page }) => {
  await open(page);
  await page.locator('[data-open-catalog="styles"]').click();
  await page.locator('[data-style-preset="singularity"]').click();
  await page.keyboard.press("Escape");
  for (const width of [1440, 1300, 1060, 920, 800, 540]) {
    await page.setViewportSize({ width, height: 740 });
    const dimensions = await page.locator(".profile-style-collections .style-options > *").evaluateAll(nodes =>
      nodes.map(el => {
        const { width, height } = el.getBoundingClientRect();
        return { width, height, overflow: Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight) };
      }));
    expect(dimensions).toHaveLength(9);
    for (const { width: w, height, overflow } of dimensions) {
      expect(Math.abs(w - dimensions[0].width)).toBeLessThan(1);
      expect(Math.abs(height - dimensions[0].height)).toBeLessThan(1);
      expect(overflow).toBeLessThanOrEqual(1);
    }
    expect(await page.locator(".settings-content-body").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test("a call background shares the draft, retries its upload once and can be detached without losing profile media", async ({ page }) => {
  const requests: Record<string, string>[] = [];
  let uploads = 0;
  await page.route("**/api/v1/uploads", route => {
    uploads++;
    return route.fulfill({ json: { id: "card-photo" } });
  });
  await page.route("**/api/v1/users/me", route => {
    if (route.request().method() !== "PUT") return route.fallback();
    const update = route.request().postDataJSON();
    requests.push(update);
    if (requests.length === 1) return route.fulfill({ status: 500, json: { code: "INTERNAL" } });
    return route.fulfill({ json: update });
  });
  const image = {
    name: "test.gif", mimeType: "image/gif", buffer: Buffer.from(
      "R0lGODlhDAAIAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQABwAAACwAAAAADAAIAAAIEgABCBxIsKDBgwgTKlzIsGHBgAAh+QQBDAABACwAAAAADAAIAIEAAP8AAAAAAAAAAAAIEgABCBxIsKDBgwgTKlzIsGHBgAA7","base64"),
  };
  await page.route("**/api/v1/media/profile-cover", route => route.fulfill({ contentType: image.mimeType, body: image.buffer }));
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.state().me.bannerMediaId = "profile-cover";
    qa.render();
  });
  await open(page);
  const preview = page.locator(".profile-call-preview");
  const upload = async () => {
    const chooser = page.waitForEvent("filechooser");
    await page.locator("#profile-callCard-upload").click();
    await (await chooser).setFiles(image);
    await expect(preview.locator('[data-profile-local="voiceCard"]')).toBeAttached();
  };
  await upload();
  await page.locator("#profile-reset").click();
  await expect(preview.locator(".voice-card-banner")).toHaveCount(0);
  await page.locator('[data-call-card-select="banner"]').click();
  await expect(preview.locator(".voice-card-banner")).toHaveAttribute("data-banner-loaded", "profile-cover");
  await upload();
  await page.locator('[data-call-card-select="colors"]').click();
  await expect(preview.locator(".voice-card-banner")).toHaveCount(0);
  await page.locator('[data-call-card-select="custom"]').click();
  await expect(preview.locator('[data-profile-local="voiceCard"]')).toBeVisible();
  await page.locator("#profile-display-input").fill("Луна");
  await page.locator('[data-open-catalog="effect"]').click();
  await page.locator('.style-choice:has([value="rain"])').click();
  await page.locator('.style-choice:has([value="sakura"])').click();
  await expect(page.locator(".profile-editor-preview .profile-effect-sakura")).toBeVisible();
  expect(uploads).toBe(0);
  expect(requests).toHaveLength(0);
  await page.locator("#profile-save").click();
  await expect(page.locator(".profile-edit-status[role=alert]")).toBeVisible();
  await expect(page.locator(".profile-catalog")).toBeVisible();
  await page.locator("#profile-save").click();
  await expect(page.locator(".profile-save-feedback")).toHaveText("Профиль сохранён");
  expect(uploads).toBe(1);
  const update = { callCard: "custom", callCardMediaId: "card-photo", displayName: "Луна", profileEffect: "sakura" };
  expect(requests).toEqual([update, update]);
  await page.keyboard.press("Escape");
  await expect(preview.locator(".voice-card-banner")).toHaveAttribute("data-banner-loaded", "card-photo");
  await page.locator("#profile-callCard-remove").click();
  await expect(preview.locator(".voice-card-banner")).toHaveCount(0);
  await page.locator("#profile-save").click();
  await expect(page.locator("#profile-save")).toBeHidden();
  expect(requests.at(-1)).toEqual({ callCard: "glass" });
  expect(await page.evaluate(() => (window as any).__CIRVO_QA__.state().me)).toMatchObject({
    callCard: "glass", callCardMediaId: "", bannerMediaId: "profile-cover",
  });
});

test("English call colors use the common picker and remain independent of profile presets", async ({ page }) => {
  const saved: Record<string, string>[] = [];
  await page.route("**/api/v1/users/me", route => {
    if (route.request().method() !== "PUT") return route.fallback();
    const update = route.request().postDataJSON();
    saved.push(update);
    return route.fulfill({ json: update });
  });
  await page.setViewportSize({ width: 920, height: 715 });
  await page.evaluate(async () => {
    const locale = "/src/app/i18n.ts";
    (await import(locale)).setLocale("en");
    (window as any).__CIRVO_QA__.render();
  });
  await open(page);
  await page.getByRole("button", { name: "Custom colors", exact: true }).click();
  for (const [part, color] of [["a", "#2255aa"], ["b", "#aa5599"]]) {
    await page.locator(`#ps-call-${part} + button`).click();
    const hex = page.locator(".cirvo-color-picker").getByLabel("HEX");
    await hex.fill(color);
    await hex.press("Enter");
  }
  await page.locator('[data-style-preset="dusk"]').click();
  await page.getByRole("button", { name: "No style", exact: true }).click();
  const wash = page.locator(".profile-call-preview .voice-card-wash");
  await expect(wash).toHaveCSS("--card-start", "#2255aa");
  await expect(wash).toHaveCSS("--card-end", "#aa5599");
  await page.locator("#profile-save").click();
  await expect(page.locator("#profile-save")).toBeHidden();
  expect(saved).toEqual([{ callCard: "#2255aa,#aa5599" }]);
});
