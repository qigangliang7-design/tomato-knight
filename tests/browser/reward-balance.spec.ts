import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

test('积分不足点击礼品兑换会提示且不生成申请', async ({ page, request }) => {
  const headers = { 'x-growth-client': '1' };
  const setup = await request.post('/api/setup', { headers, data: {
    token: 'e2e-only-setup-token', username: 'balance-test-parent',
    password: 'balance-test-password', nickname: '测试孩子',
  }});
  expect(setup.ok()).toBeTruthy();
  const reward = await request.post('/api/rewards', { headers, data: {
    request_id: randomUUID(), title: '测试礼品', cost: 30,
  }});
  expect(reward.ok()).toBeTruthy();
  const pairing = await request.post('/api/pairing-code', { headers, data: {} });
  expect(pairing.ok()).toBeTruthy();
  const { code } = await pairing.json();
  await page.goto('/');
  await page.getByRole('button', { name: '儿童设备配对', exact: true }).click();
  await page.getByLabel('配对码', { exact: true }).fill(code);
  await page.getByRole('button', { name: '连接番茄小骑士', exact: true }).click();
  await page.getByRole('button', { name: '我的奖励', exact: true }).click();
  const dialogPromise = page.waitForEvent('dialog');
  const clickPromise = page.getByRole('button', { name: '我想兑换', exact: true }).click();
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe('alert');
  expect(dialog.message()).toBe('积分还不够哦！当前有 0 分，兑换需要 30 分，还差 30 分。');
  await dialog.accept();
  await clickPromise;
  const state = await request.get('/api/state');
  expect(state.ok()).toBeTruthy();
  expect((await state.json()).redemptions).toHaveLength(0);
});
