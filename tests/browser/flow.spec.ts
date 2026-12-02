import { test, expect } from "@playwright/test";
test("家长下发 → 儿童完成 → 奖励兑换 → 断网补交 → 手机布局", async ({
  browser,
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByLabel("初始化口令").fill("e2e-only-setup-token");
  await page.getByLabel("孩子的昵称").fill("小树");
  await page.getByLabel("家长账号").fill("parent");
  await page.getByLabel("密码", { exact: true }).fill("local-test-password");
  await page.getByRole("button", { name: "创建家庭" }).click();
  await expect(page.getByRole("button", { name: "＋ 添加任务" })).toBeVisible();
  async function add(title: string) {
    await page.getByRole("button", { name: "＋ 添加任务" }).click();
    await page.getByLabel("任务名称").fill(title);
    await page.getByRole("button", { name: "保存任务" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await add("数学第1面");
  await add("整理书包");
  await page.getByRole("button", { name: "奖励兑换", exact: true }).click();
  await page.getByRole("button", { name: "＋ 添加奖励" }).click();
  await page.getByLabel("奖励名称").fill("选择一次亲子游戏");
  await page.getByLabel("所需积分").fill("2");
  await page.getByRole("button", { name: "保存奖励" }).click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: "生成配对码" }).click();
  const code = await page.locator(".pair-code").innerText();
  const ctx = await browser.newContext({
      viewport: { width: 1133, height: 744 },
    }),
    child = await ctx.newPage();
  child.on("pageerror", (e) => errors.push(e.message));
  await child.goto("/");
  await child.getByRole("button", { name: "儿童设备配对" }).click();
  await child.getByLabel("配对码", { exact: true }).fill(code);
  await child.getByRole("button", { name: "连接番茄小骑士" }).click();
  await expect(child.getByRole("button", { name: /数学第1面/ })).toBeVisible();
  await child.getByRole("button", { name: "▶ 开始专注" }).click();
  await expect(child.getByRole("button", { name: "Ⅱ 暂停" })).toBeVisible();
  await child.getByRole("button", { name: "Ⅱ 暂停" }).click();
  await expect(
    child.getByRole("button", { name: "▶ 继续", exact: true }),
  ).toBeVisible();
  await child.reload();
  await expect(
    child.getByRole("button", { name: "▶ 继续", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "今日计划", exact: true }).click();
  const focusRow = page.locator(".manage-row").filter({ hasText: "数学第1面" });
  await expect(focusRow.getByTestId("task-focus")).toContainText("已专注");
  await expect(focusRow.getByTestId("task-focus")).toContainText("已暂停");
  await child.screenshot({
    path: "test-results/child-ipad.png",
    fullPage: true,
  });
  child.on("dialog", (d) => d.accept());
  await child.getByRole("button", { name: "✓ 我完成了" }).click();
  await expect(child.locator(".points")).toContainText("2");
  await expect(child.locator(".sync")).toHaveText("已同步");
  await child.getByRole("button", { name: "我的奖励" }).click();
  await child.getByRole("button", { name: "我想兑换" }).click();
  await expect(
    child.getByRole("button", { name: "等待家长确认" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "奖励兑换", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "确认兑换", exact: true }),
  ).toBeVisible();
  page.on("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "确认兑换", exact: true }).click();
  await expect(child.locator(".points")).toContainText("可用积分0");
  await child.getByRole("button", { name: "今日任务" }).click();
  await child.getByRole("button", { name: /整理书包/ }).click();
  await child.waitForFunction(
    () => navigator.serviceWorker.controller !== null,
  );
  await ctx.setOffline(true);
  await child.getByRole("button", { name: "✓ 我完成了" }).click();
  await expect(child.locator(".sync")).toContainText("待同步");
  await child.reload();
  await expect(child.locator(".sync")).toContainText("待同步");
  await ctx.setOffline(false);
  await expect(child.locator(".sync")).toHaveText("已同步", { timeout: 20000 });
  await expect(child.locator(".points")).toContainText("今日获得4");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "今日计划" }).click();
  await expect(page.getByText("整理书包", { exact: true })).toBeVisible();
  await expect(page.locator(".points")).toContainText("今日获得4");
  await page.screenshot({
    path: "test-results/parent-phone.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    await child.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
  await add("语文阅读");
  await expect(child.getByRole("button", { name: /语文阅读/ })).toBeVisible();
  await child.getByRole("button", { name: /语文阅读/ }).click();
  await child.getByRole("button", { name: "▶ 开始专注" }).click();
  await expect(child.getByRole("button", { name: "Ⅱ 暂停" })).toBeVisible();
  const row = page.locator(".manage-row").filter({ hasText: "语文阅读" });
  await row.getByRole("button", { name: "取消", exact: true }).click();
  await expect(
    child.getByRole("heading", { name: "计划有调整，请重置这一段" }),
  ).toBeVisible();
  await expect(
    child.getByRole("button", { name: "▶ 继续", exact: true }),
  ).toBeDisabled();
  await child.getByRole("button", { name: "重置计时" }).click();
  await expect(child.locator(".sync")).toHaveText("已同步");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByLabel("新家长账号", { exact: true }).fill("mother");
  await page
    .getByLabel("新家长密码", { exact: true })
    .fill("mother-password-123");
  await page.getByLabel("再次输入新密码").fill("mother-password-123");
  await page.getByRole("button", { name: "创建家长账号", exact: true }).click();
  await expect(page.getByText("妈妈 · mother", { exact: true })).toBeVisible();
  const momCtx = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const mom = await momCtx.newPage();
  await mom.goto("/");
  await mom.getByLabel("家长账号", { exact: true }).fill("mother");
  await mom.getByLabel("密码", { exact: true }).fill("mother-password-123");
  await mom.getByRole("button", { name: "进入家长管理" }).click();
  await mom.getByRole("button", { name: "成长记录", exact: true }).click();
  mom.on("dialog", (d) => d.accept("奖励点错了"));
  await mom.getByLabel("奖励积分", { exact: true }).fill("2");
  await mom.getByLabel("奖励原因", { exact: true }).fill("主动收拾书包");
  await mom.getByRole("button", { name: "确认奖励积分", exact: true }).click();
  await expect(
    mom.getByText("妈妈额外奖励：主动收拾书包", { exact: true }),
  ).toBeVisible();
  await expect(child.locator(".points")).toContainText("今日获得6");
  await mom.screenshot({
    path: "test-results/bonus-phone.png",
    fullPage: true,
  });
  await mom.getByRole("button", { name: "撤销奖励", exact: true }).click();
  await expect(child.locator(".points")).toContainText("今日获得4");
  await expect(mom.getByText("已撤销", { exact: true })).toBeVisible();
  expect(
    await mom.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  // An unavailable redemption explains why and never sends an application.
  child.removeAllListeners("dialog");
  const notices: string[] = [];
  child.on("dialog", async d => {notices.push(d.message()); await d.accept();});
  let requests = 0;
  child.on("request", r => {if(r.method()==="POST" && /\/(?:rewards\/[^/]+\/request|savings\/request)$/.test(new URL(r.url()).pathname)) requests++;});
  await child.getByRole("button", {name:"我的奖励", exact:true}).click();
  // Existing reward costs 2, while the child has 2 remaining points: change to 30 via parent.
  await page.getByRole("button", {name:"奖励兑换",exact:true}).click();
  await page.getByRole("button", {name:"编辑",exact:true}).click();
  await page.getByLabel("所需积分").fill("30");
  await page.getByRole("button", {name:"保存奖励"}).click();
  await expect(child.locator(".reward-price")).toContainText("30");
  await child.getByRole("button", {name:"我想兑换",exact:true}).click();
  expect(notices.pop()).toContain("积分还不够");
  await child.getByRole("button",{name:"时间储蓄罐",exact:true}).click();
  await child.getByRole("button",{name:"申请兑换 5 分钟游戏",exact:true}).click();
  expect(notices.pop()).toContain("可用专注时间还不够");
  expect(requests).toBe(0);
  await momCtx.close();
  await ctx.close();
});
