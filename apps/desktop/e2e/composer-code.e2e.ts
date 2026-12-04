import { expect, test, type Page } from "@playwright/test";

const composer = "#send-form textarea[name=body]";

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(5));
});

async function pasteFile(page: Page, name: string, type: string, options: { fromBody?: boolean; itemOnly?: boolean } = {}) {
  await page.evaluate(({ composer, name, type, options }) => {
    const data = new DataTransfer();
    data.items.add(new File([name], name, { type }));
    if (options.itemOnly) Object.defineProperty(data, "files", { value: [] });
    const target = options.fromBody ? document.body : document.querySelector(composer)!;
    target.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true, cancelable: true, clipboardData: data,
    }));
  }, { composer, name, type, options });
}

test("clipboard PNG, GIF and files use the attachment draft in chat and DM", async ({ page }) => {
  const uploads: string[] = [];
  await page.route("**/api/v1/uploads", (route) => {
    const body = route.request().postData() ?? "";
    uploads.push(body);
    const filename = /filename="([^"]+)"/.exec(body)?.[1];
    const contentType = /Content-Type:\s*([^\r\n]+)/i.exec(body)?.[1];
    return route.fulfill({ json: { id: `upload-${uploads.length}`, filename, contentType, sizeBytes: 10 } });
  });
  await page.locator(composer).fill("Черновик");
  await pasteFile(page, "screenshot.png", "image/png");
  await expect(page.locator(".pending-chip")).toContainText("screenshot.png");
  await expect(page.locator(composer)).toHaveValue("Черновик");
  await page.locator(composer).blur();
  await pasteFile(page, "animation.gif", "image/gif", { fromBody: true });
  await expect(page.locator(".pending-chip").nth(1)).toContainText("animation.gif");

  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    Object.assign(qa.state(), {
      dmMode: true, selectedChannelId: "qa-dm", messages: [],
      dms: [{
        channelId: "qa-dm", createdAt: "2026-10-10T00:00:00Z", unreadCount: 0,
        peer: { userId: "qa-user-1", username: "qa_user_1", online: true },
      }],
    });
    qa.render();
  });
  await expect(page.locator(composer)).toHaveValue("");
  await pasteFile(page, "notes.txt", "text/plain", { itemOnly: true });
  await expect(page.locator(".pending-chip")).toHaveCount(1);
  await expect(page.locator(".pending-chip")).toContainText("notes.txt");
  expect(uploads).toHaveLength(3);
  expect(uploads[0]).toContain("Content-Type: image/png");
  expect(uploads[1]).toContain("Content-Type: image/gif");
  expect(uploads[2]).toContain("Content-Type: text/plain");
  const nativeTextPaste = await page.locator(composer).evaluate(input => {
    const data = new DataTransfer();
    data.setData("text/plain", "Обычный текст");
    return input.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true, cancelable: true, clipboardData: data,
    }));
  });
  expect(nativeTextPaste).toBe(true);
});

test("Shift+Enter adds a line and Enter sends the fenced source unchanged", async ({ page }) => {
  await page.route("**/api/v1/channels/qa-chat/messages", (route) => route.fulfill({ json: {} }));
  const input = page.locator(composer);
  await input.fill("```js");
  await input.press("Shift+Enter");
  await page.keyboard.insertText('console.log("hello");');
  await input.press("Shift+Enter");
  await page.keyboard.insertText("```");
  const body = "```js\nconsole.log(\"hello\");\n```";
  await expect(input).toHaveValue(body);
  const sent = page.waitForRequest(request =>
    request.method() === "POST" && request.url().endsWith("/channels/qa-chat/messages"));
  await input.press("Enter");
  expect((await sent).postDataJSON().body).toBe(body);
});

test("user and assistant code is highlighted, collapsible and downloadable as text", async ({ page }) => {
  const source = 'const tag = "<img alt=sample>";\n  console.log(tag, "```");';
  await page.evaluate((source) => {
    const qa = (window as any).__CIRVO_QA__;
    const s = qa.state();
    const raw = "https://example.test/this-is-literal\n<img alt=sample>\n```js\n" + source + "\n```";
    s.messages.push(
      { id: "qa-code-user", channelId: "qa-chat", authorId: "qa-me", kind: "user", body: raw, createdAt: new Date().toISOString() },
      { id: "qa-code-bot", channelId: "qa-chat", authorId: "assistant", kind: "bot_assistant", body: raw, createdAt: new Date().toISOString() },
    );
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async (value: string) => { (window as any).__qaCopiedCode = value; },
    } });
    qa.render();
  }, source);

  const user = page.locator('[data-id="qa-code-user"]');
  const bot = page.locator('[data-id="qa-code-bot"]');
  for (const message of [user, bot]) {
    await expect(message.locator(".md-code-lang")).toHaveText("js");
    await expect(message.locator(".md-code-block .hljs-keyword")).toHaveText("const");
    await expect(message.locator(".message-body img, .message-body script")).toHaveCount(0);
  }
  await expect(bot.locator(".message-body a")).toHaveCount(0);
  await expect(bot.locator(".message-body")).toContainText("https://example.test/this-is-literal");
  await bot.locator(".md-code-head").click();
  await expect(bot.locator(".md-code-block")).toBeHidden();
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  await expect(bot.locator(".md-code-block")).toBeHidden();
  await bot.locator(".md-code-head").click();
  await expect(bot.locator(".md-code-block")).toBeVisible();
  await bot.getByRole("button", { name: "Копировать код" }).click();
  expect(await page.evaluate(() => (window as any).__qaCopiedCode)).toBe(source);

  const result = page.waitForEvent("download");
  await bot.getByRole("button", { name: "Скачать код как .txt" }).click();
  const download = await result;
  expect(download.suggestedFilename()).toBe("code.txt");
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString("utf8")).toBe(source);
});
