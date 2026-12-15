import { expect, test } from "@playwright/test";

for (const selected of ["qa-chat", "qa-voice"]) {
  test(`dragging a voice channel with ${selected} selected only updates the sidebar`, async ({ page }) => {
    const patches: { position: number; categoryId?: string }[] = [];
    await page.route("**/api/**", async route => {
      if (route.request().method() === "PATCH") patches.push(route.request().postDataJSON());
      await route.fulfill({ json: { items: [] } });
    });
    await page.routeWebSocket("**/ws*", () => {});
    await page.goto("/");
    await page.waitForFunction(() => "__CIRVO_QA__" in window);
    await page.evaluate(async selected => {
      const qa = (window as any).__CIRVO_QA__;
      qa.seed(15);
      const s = qa.state();
      s.selectedChannelId = selected;
      s.channels[1].position = 200;
      s.channels.push({ ...s.channels[1], id: "voice2", name: "Second", position: 300, actions: ["channel.view"] });
      qa.render();
      const { setRenderer } = await import("/src/app/runtime.ts");
      const { render } = await import("/src/app/ui/renderer.ts");
      const renders: string[][] = (window as any).renders = [];
      setRenderer((regions: Set<string>) => { renders.push([...regions]); render(regions); });
    }, selected);
    const message = page.locator("#send-form textarea[name=body]");
    if (selected === "qa-chat") await message.fill("draft");
    const source = page.locator('[data-ch="voice2"]');
    const target = page.locator('[data-ch="qa-voice"]');
    await source.dragTo(target, { targetPosition: { x: 25, y: 3 } });
    await expect.poll(() => patches.length).toBe(1);
    expect(patches).toEqual([{ position: 100 }]);
    const order = () => page.locator("[data-ch]").evaluateAll(els => els.map(el => el.getAttribute("data-ch")));
    expect(await order()).toEqual(["qa-chat", "voice2", "qa-voice"]);
    const state = await page.evaluate(() => {
      const qa = (window as any).__CIRVO_QA__;
      const channel = () => qa.state().channels.find((c: any) => c.id === "voice2");
      const { actions, ...payload } = channel();
      qa.event({ event: "channel.updated", payload: { ...payload, categoryId: null } });
      return { actions: channel().actions, selected: qa.state().selectedChannelId, renders: (window as any).renders };
    });
    expect(state).toEqual({ actions: ["channel.view"], selected, renders: [["channels"]] });
    if (selected === "qa-chat") {
      await expect(message).toHaveValue("draft");
      await expect(message).toBeEnabled();
      await expect(page.locator(".member-sidebar")).toBeVisible();
    }
    // Dropping at the current position is a no-op. A remote move still renders.
    await source.dragTo(target, { targetPosition: { x: 25, y: 3 } });
    await page.evaluate(() => {
      const qa = (window as any).__CIRVO_QA__;
      const { actions, ...other } = qa.state().channels.find((c: any) => c.id === "voice2");
      qa.event({ event: "channel.updated", payload: { ...other, position: 400 } });
    });
    await expect.poll(order).toEqual(["qa-chat", "qa-voice", "voice2"]);
    expect(patches).toHaveLength(1);
    expect(await page.evaluate(() => (window as any).renders)).toEqual([["channels"], ["channels"]]);
  });
}

test("dense positions exclude hidden threads and cross-category moves explicitly update the category", async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { items: [] } }));
  await page.routeWebSocket("**/ws*", () => {});
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  const result = await page.evaluate(async () => {
    const qa = (window as any).__CIRVO_QA__;
    qa.seed(5);
    const s = qa.state();
    const voice = s.channels[1];
    s.channels.push({ ...voice, id: "moved", position: 2 },
      { ...voice, id: "hidden", kind: "thread" }, { ...voice, id: "archive", archivedAt: voice.createdAt });
    s.categories = [{ id: "music", name: "Music", position: 1, workspaceId: "qa-ws", createdAt: voice.createdAt }];
    const { moveChannelTo } = await import("/src/app/ui/members.ts");
    const { uiContext } = await import("/src/app/state.ts");
    const writes: unknown[] = [];
    uiContext.httpClient.patch = async (path: string, body: unknown) => { writes.push([path.split("/").pop(), body]); };
    await moveChannelTo("moved", null, "qa-voice", false);
    await moveChannelTo("moved", "music", null, false);
    uiContext.httpClient.patch = async () => { throw new Error("failed"); };
    await moveChannelTo("moved", null, "qa-chat", false);
    return { writes, restored: s.channels.find((c: any) => c.id === "moved").categoryId };
  });
  expect(result).toEqual({ writes: [
    ["qa-chat", { position: 100 }], ["moved", { position: 200 }], ["qa-voice", { position: 300 }],
    ["moved", { position: 100, categoryId: "music" }],
  ], restored: "music" });
});
