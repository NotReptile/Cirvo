import { expect, test, type Page } from "@playwright/test";

const composer = "#send-form textarea[name=body]";

test("assistant cards share message actions and immediately update deleted quotations", async ({page}) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, state = qa.state();
    const prompt = {...state.messages[0], id:"prompt", kind:"user", authorId:state.me.id, body:"Prompt"};
    state.messages = [prompt, {...prompt, id:"answer", kind:"bot_assistant", authorId:"assistant",
      body:"**Answer**", replyTo:{messageId:"prompt",authorId:prompt.authorId,body:prompt.body}}];
    qa.render();
  });
  const bot = page.locator('.message[data-id="answer"]');
  await bot.hover();
  for (const action of ["react","reply","pin","delete"]) await expect(bot.locator(".action-"+action)).toBeVisible();
  await expect(bot.locator(".action-edit")).toHaveCount(0);
  const pinned = page.waitForRequest(r => r.method() === "PUT" && r.url().endsWith("/messages/answer/pin"));
  await bot.locator(".action-pin").click();
  await pinned;
  const action = page.locator("#action-feedback");
  await expect(action).toHaveText("Закреплено");
  await expect(action).toHaveCSS("clip-path", "inset(50%)");
  await expect(page.locator(".status-bar")).toHaveCount(0);
  await page.evaluate(() => (window as any).__CIRVO_QA__.render());
  await expect(action).toHaveText("Закреплено");
  await expect(page.locator(".status-bar")).toHaveCount(0);
  await bot.locator(".action-reply").click();
  await expect(page.locator(".reply-bar")).toContainText("Ассистент Cirvo");
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__;
    qa.event({event:"message.deleted",channelId:"qa-chat",payload:{id:"prompt"}});
  });
  await expect(bot.locator(".reply-snippet")).toHaveText(/Исходное сообщение удалено/);
  await expect(bot.locator("[data-jump-id]")).toHaveCount(0);
  await bot.hover();
  await bot.locator(".action-react").click();
  const reaction = page.waitForRequest(r => r.url().includes("/messages/answer/reactions/"));
  await page.locator("#cirvo-emoji-picker .ep-emoji").first().click();
  await reaction;
  await bot.hover();
  await bot.locator(".action-delete").click();
  await page.getByRole("dialog").getByRole("button", {name:"Удалить", exact:true}).click();
  await expect(bot).toHaveCount(0);
});

test("deleting an original updates its quote even without a socket event", async ({page}) => {
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, state = qa.state();
    const original = {...state.messages[0], id:"original", kind:"user", authorId:state.me.id};
    state.messages = [original, {...original, id:"followup", body:"Follow-up",
      replyTo:{messageId:original.id, authorId:original.authorId, body:original.body}}];
    qa.render();
  });
  const original = page.locator('.message[data-id="original"]');
  await original.hover();
  await original.locator(".action-delete").click();
  await page.getByRole("dialog").getByRole("button", {name:"Удалить", exact:true}).click();
  const reply = page.locator('.message[data-id="followup"]');
  await expect(reply.locator(".reply-snippet")).toHaveText(/Исходное сообщение удалено/);
  await expect(reply.locator("[data-jump-id]")).toHaveCount(0);
});

test("a stale quote becomes unavailable when its original returns 404", async ({page}) => {
  await page.route("**/messages?*around=missing", route => route.fulfill({
    status:404, json:{error:{code:"resource_not_found_or_not_visible",message:"message not found"}},
  }));
  await page.evaluate(() => {
    const qa = (window as any).__CIRVO_QA__, state = qa.state();
    state.messages = [{...state.messages[0], id:"reply", kind:"user", body:"Follow-up",
      replyTo:{messageId:"missing", authorId:state.me.id, body:"Previously visible"}}];
    qa.render();
  });
  const snippet = page.locator('.message[data-id="reply"] .reply-snippet');
  await snippet.click();
  await expect(snippet).toHaveText(/Сообщение удалено или недоступно/);
  await expect(snippet).not.toHaveAttribute("data-jump-id");
});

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

test("code stays escaped and usable if loading the syntax module fails", async ({ page }) => {
  const url = "**/src/app/codeHighlight.ts*";
  await page.route(url, route=>route.abort());
  const request = page.waitForRequest(url);
  const source = 'const tag = "<img onerror=alert(1)>";';
  await page.evaluate(source=>{
    const qa = (window as any).__CIRVO_QA__;
    const first = qa.state().messages[0];
    qa.state().messages = [{...first,body:"```js\n"+source+"\n```"}];
    qa.render();
  },source);
  await request;
  await expect(page.locator("#message-list .md-code-block code")).toHaveText(source);
  await expect(page.locator("#message-list :is(.md-code-block img,script)")).toHaveCount(0);
  await page.locator("#message-list .md-code-head").click();
  await expect(page.locator("#message-list .md-code-block")).toBeHidden();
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
    for (const selector of [".md-code-head", ".md-code-lang", ".md-code-action", ".md-code-action svg"]) {
      await expect(message.locator(selector).first()).toHaveCSS("cursor","pointer");
    }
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
