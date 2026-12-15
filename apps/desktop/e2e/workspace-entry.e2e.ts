import { expect, test, type Page } from "@playwright/test";

async function openRail(page: Page, locale = "ru") {
  await page.addInitScript(lang => localStorage.setItem("cirvo:locale", lang), locale);
  await page.routeWebSocket("**/ws*", () => {});
  await page.route("**/api/**", r => r.fulfill({ json:{items:[], actions:["channel.view"]} }));
  await page.goto("/");
  await page.waitForFunction(() => "__CIRVO_QA__" in window);
  await page.evaluate(() => (window as any).__CIRVO_QA__.seed(3));
}

test("a server name suggests an editable address and validation preserves the draft", async ({page}) => {
  await openRail(page);
  const posts: {name:string;slug:string}[] = [];
  await page.route("**/api/v1/workspaces", async route => {
    const data = route.request().postDataJSON();
    posts.push(data);
    if (posts.length === 1) return route.fulfill({status:409, json:{error:{code:"conflict",message:"slug already taken"}}});
    return route.fulfill({status:201, json:{id:"new",...data}});
  });
  const button = page.getByRole("button",{name:"Создать сервер",exact:true});
  await button.click();
  const dialog = page.getByRole("dialog",{name:"Новый сервер"});
  const name = dialog.getByLabel("Название",{exact:true});
  const slug = dialog.getByLabel("Короткий адрес");
  const submit = dialog.getByRole("button",{name:"Создать",exact:true});
  const error = dialog.getByRole("alert");
  await expect(name).toBeFocused();
  await name.fill("   ");
  await name.press("Enter");
  await expect(name).toHaveAttribute("aria-invalid","true");
  await name.fill("Я".repeat(65));
  await submit.click();
  await expect(error).toContainText("128");
  await name.fill("  Новая  игра!  ");
  await expect(slug).toHaveValue("novaya-igra");
  await slug.fill("моя игра");
  await name.fill("  Новая игра 2  ");
  await expect(slug).toHaveValue("моя игра");
  await submit.click();
  await expect(slug).toBeFocused();
  await expect(error).toContainText("дефис");
  await slug.fill("ends-");
  await slug.press("Enter");
  await expect(slug).toHaveAttribute("aria-invalid","true");
  expect(posts).toHaveLength(0);
  await dialog.getByRole("button",{name:"Составить адрес по названию"}).click();
  await expect(slug).toHaveValue("novaya-igra-2");
  await slug.press("Enter");
  await expect(error).toContainText("занят");
  await expect(slug).toBeFocused();
  await expect(name).toHaveValue("  Новая игра 2  ");
  await slug.fill("  My-Game  ");
  await submit.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-ws=new]")).toHaveClass(/active/);
  expect(posts).toEqual([{name:"Новая игра 2",slug:"novaya-igra-2"},{name:"Новая игра 2",slug:"my-game"}]);
});

test("invite preview ignores stale results and accepting an invalid invite keeps the code", async ({page}) => {
  await page.setViewportSize({width:340,height:525});
  await openRail(page,"en");
  const requests:string[] = [];
  let release!: () => void;
  const wait = new Promise<void>(r => {release = r;});
  await page.route("**/api/v1/invites/**", async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    requests.push(req.method()+" "+path);
    if (req.method() === "POST") return route.fulfill({status:410,json:{error:{code:"conflict",message:"invite expired"}}});
    if (path.endsWith("aaaaaaaaaaaaa")) {
      await wait;
      return route.fulfill({json:{workspaceName:"First"}});
    }
    return route.fulfill({json:{workspaceName:"Second <b>server</b>"}});
  });
  const launcher = page.getByRole("button",{name:"Accept invite"});
  await launcher.click();
  const dialog = page.getByRole("dialog",{name:"Accept invite"});
  const code = dialog.getByLabel("Invite code");
  await expect(code).toBeFocused();
  await code.fill("bad code");
  await code.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("without spaces");
  expect(requests).toEqual([]);
  try {
    await code.fill("aaaaaaaaaaaaa");
    await expect.poll(()=>requests.length).toBe(1);
    const join = dialog.getByRole("button",{name:"Join"});
    const before = await join.boundingBox();
    await code.fill(" BBBBBBBBBBBBB ");
    await expect(dialog.getByRole("status")).toHaveText("Second <b>server</b>");
    expect(await join.boundingBox()).toEqual(before);
    const pending = page.waitForResponse("**/invites/aaaaaaaaaaaaa");
    release();
    await pending;
    await expect(dialog.getByRole("status")).toHaveText("Second <b>server</b>");
    await expect(dialog.locator(".entry-preview b")).toHaveCount(0);
  } finally { release(); }
  await code.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("no longer valid");
  await expect(code).toHaveValue(" BBBBBBBBBBBBB ");
  expect(requests).toEqual(["GET /api/v1/invites/aaaaaaaaaaaaa","GET /api/v1/invites/bbbbbbbbbbbbb","POST /api/v1/invites/bbbbbbbbbbbbb/accept"]);
  expect(await dialog.evaluate(el => el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(launcher).toBeFocused();
});

test("repeated confirmation keeps just one request in flight", async ({page}) => {
  await openRail(page);
  let release!: () => void;
  const pending = new Promise<void>(r => {release = r;});
  let posts = 0;
  await page.route("**/api/v1/workspaces", async route => {
    posts++;
    await pending;
    return route.fulfill({status:201, json:{id:"once",...route.request().postDataJSON()}});
  });
  await page.locator("#ws-rail-create").click();
  const dialog = page.locator(".workspace-entry");
  await dialog.locator("[name=name]").fill("Вечер пятницы");
  try {
    await page.keyboard.press("Enter");
    await expect(dialog.locator("form")).toHaveAttribute("aria-busy","true");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(dialog.locator(".dlg-confirm")).toBeDisabled();
  } finally { release(); }
  await expect(page.locator("[data-ws=once]")).toHaveClass(/active/);
  expect(posts).toBe(1);
});
