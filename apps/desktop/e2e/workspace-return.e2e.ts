import { expect, test } from "@playwright/test";

test.beforeEach(async ({page}) => {
  await page.route("**/api/**", route => route.fulfill({ json:{items:[], actions:["channel.view","message.write"]} }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(5));
});

test("returning from DMs keeps the last voice room without fetching the whole workspace", async ({page}) => {
  const calls:string[] = [];
  page.on("request", r => {
    if (/workspaces\/qa-ws\/(channels|categories|members)|qa-chat\/messages/.test(r.url())) calls.push(r.url());
  });
  const room = page.locator("[data-ch=qa-voice]");
  await room.click();
  await expect(room).toHaveClass(/active/);
  await page.locator("#ws-rail-dm").click();
  await page.locator("[data-ws=qa-ws]").click();
  await expect(room).toHaveClass(/active/);
  await expect(page.locator("main.content h2")).toContainText("Голос");
  await expect(page.locator("#message-list")).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("pending history keeps the header, members and composer in place, without a stale DM or empty workspace", async ({page}) => {
  let resume!:()=>void;
  const pending = new Promise<void>(r=>{resume=r;});
  const message = {id:"returned",channelId:"qa-chat",authorId:"qa-user-1",body:"После возврата",createdAt:"2026-10-01T10:00:00Z"};
  await page.route("**/qa-chat/messages?limit=50",async route=>{
    await pending;
    await route.fulfill({json:{items:[message]}});
  });
  await page.locator("#ws-rail-dm").click();
  await page.locator("[data-ws=qa-ws]").click();
  const selectors=[".channel-header",".member-sidebar","#send-form"];
  const rects = () => Promise.all(selectors.map(selector=>page.locator(selector).first().boundingBox()));
  try {
    await expect(page.locator("#message-list[aria-busy=true] .conversation-skeleton")).toBeVisible();
    await expect(page.locator(".dm-home,main.content .empty,.message")).toHaveCount(0);
    const before = await rects();
    expect(before.every(Boolean)).toBe(true);
    resume();
    await expect(page.locator("#message-list")).toContainText(message.body);
    expect(await rects()).toEqual(before);
    await expect(page.locator(".conversation-skeleton, #message-list[aria-busy]")).toHaveCount(0);
  } finally { resume(); }
});

test("a channel invite accepted from DMs opens just that channel and leaves other messages unread",async ({page})=>{
  const opened:string[] = [];
  await page.route("**/invites/test-invite/accept",route=>route.fulfill({json:{workspaceId:"new",channelId:"target"}}));
  await page.route("**/api/v1/workspaces",route=>route.fulfill({json:{items:[{id:"new",name:"New"}]}}));
  await page.route("**/workspaces/new/channels",route=>route.fulfill({json:{items:["skip","target"].map(id=>({
    id,workspaceId:"new",kind:"text",name:id,actions:["channel.view"],
  }))}}));
  page.on("request",r=>{
    if (/channels\/(skip|target)\/messages\?/.test(r.url())) opened.push(new URL(r.url()).pathname);
  });
  await page.locator("#ws-rail-dm").click();
  await page.locator("#ws-rail-invite").click();
  await page.locator(".dlg-card input").fill("test-invite");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-ch=target]")).toHaveClass(/active/);
  await expect.poll(()=>opened).toEqual(["/api/v1/channels/target/messages"]);
});

test("a workspace that finishes loading late cannot pull the user out of DMs",async ({page})=>{
  await page.evaluate(()=>{
    const qa=(window as any).__CIRVO_QA__,s=qa.state();
    s.workspaces.push({...s.workspaces[0],id:"other",name:"Second"});
    qa.render();
  });
  let resume!:()=>void;
  const pending=new Promise<void>(r=>{resume=r;});
  await page.route("**/workspaces/other/channels",async route=>{
    await pending;
    await route.fulfill({json:{items:[{id:"room",workspaceId:"other",kind:"text",name:"Новое",actions:["channel.view"]}]}});
  });
  await page.locator("[data-ws=other]").click();
  try {
    await expect(page.locator(".workspace-skeleton")).toBeVisible();
    await page.locator("#ws-rail-dm").click();
    const response=page.waitForResponse("**/workspaces/other/channels");
    resume();
    await response;
    await page.waitForFunction(()=>(window as any).__CIRVO_QA__.state().channels.length>0);
    await expect(page.locator(".dm-home")).toBeVisible();
    await page.locator("[data-ws=other]").click();
    await expect(page.locator("[data-ch=room]")).toHaveClass(/active/);
  } finally {resume();}
});
