import { test, expect } from '@playwright/test';

test('专注时间不足点击游戏兑换会提示且不生成申请', async ({ page, request }) => {
  const headers = { 'x-growth-client': '1' };
  const setup = await request.post('/api/setup', { headers, data: {
    token: 'e2e-only-setup-token', username: 'game-test-parent',
    password: 'game-test-password', nickname: '测试孩子',
  }});
  expect(setup.ok()).toBeTruthy();
  const pairing = await request.post('/api/pairing-code', { headers, data: {} });
  expect(pairing.ok()).toBeTruthy();
  const { code } = await pairing.json();
  await page.goto('/');
  await page.getByRole('button', { name: '儿童设备配对', exact: true }).click();
  await page.getByLabel('配对码', { exact: true }).fill(code);
  await page.getByRole('button', { name: '连接番茄小骑士', exact: true }).click();
  await page.getByRole('button', { name: '时间储蓄罐', exact: true }).click();
  const dialogPromise = page.waitForEvent('dialog');
  const clickPromise = page.getByRole('button', { name: '申请兑换 5 分钟游戏', exact: true }).click();
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe('alert');
  expect(dialog.message()).toBe('可用专注时间还不够哦！当前有 0 分钟，需要 30 分钟才能兑换 5 分钟游戏。待复评和定期中的时间暂不可用。');
  await dialog.accept();
  await clickPromise;
  const state = await request.get('/api/state');
  expect(state.ok()).toBeTruthy();
  const { savings } = await state.json();
  expect(savings.pending).toHaveLength(0);
  expect(savings.seconds).toBe(0);
  expect(savings.weeklyRemaining).toBe(30);
});
