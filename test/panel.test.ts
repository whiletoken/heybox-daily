import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HeyboxApiError, HeyboxClient } from '../dist/client.js';
import { LoginChallengeManager } from '../dist/panel/login.js';
import { createPanelServer, resolvePublicDir } from '../dist/panel/server.js';
import { PanelService } from '../dist/panel/service.js';
import { beijingDate, PanelStore } from '../dist/panel/store.js';
import type { Config, SignState, TaskListResult } from '../dist/types.js';

function makeConfig(id: string, nickname = '测试盒友'): Config {
  return {
    session: {
      heybox_id: id,
      pkey: `pkey-${id}`,
      device_id: `dev-${id}`,
      x_xhh_tokenid: 'B' + 'a'.repeat(88),
    },
    device: { model: 'PKJ110', osVersion: '17' },
    app: { version: '1.3.398', build: '1142', shaderVersion: '14' },
    profile: { nickname },
  };
}

function createTempDirs() {
  const root = mkdtempSync(path.join(tmpdir(), 'heybox-panel-'));
  const privateDir = path.join(root, 'private');
  const stateDir = path.join(root, 'state');
  return {
    root,
    privateDir,
    stateDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function makeMockClient(account: string, nowMs: number) {
  const signedDate = Math.floor((nowMs / 1000 + 8 * 3600) / 86400);
  const taskResult: TaskListResult = {
    user: {
      userid: account,
      username: `昵称${account}`,
      battery: 12,
      level_info: { exp: 150, coin: 300, level: 4, max_exp: 500 },
    },
    task_list: [
      {
        title: '每日任务',
        tasks: [
          { title: '签到', state: 'finish' },
          { title: '分享帖子', state: 'finish', report_extra: { task_id: '1' } },
          { title: '分享游戏', state: 'finish', report_extra: { task_id: '19' } },
          { title: '分享评价', state: 'finish', report_extra: { task_id: '31' } },
        ],
      },
    ],
  };
  const signState: SignState = { state: 'ok', signed_date: signedDate };
  const client = {
    tasks: async () => taskResult,
    signState: async () => signState,
    sign: async () => signState,
    report: async () => ({ status: 'ok' }),
    web: async <T>(endpoint: string, extra?: Record<string, string>) => {
      if (endpoint === '/store/roll_room_v2/room_list') {
        return [{ award_id: 1001, status: 0 }] as T;
      }
      if (endpoint === '/store/roll_room_v2/get_home_info') {
        return {
          logined: true,
          heybox_id: account,
          joined: false,
          baned: false,
          my_ticket: 0,
          award_info: {
            award_id: Number(extra?.award_id || 1001),
            award_name: '测试奖品',
            status: 0,
            award_number: 5,
            award_end_time: '2026-12-31 23:59',
          },
          front_task: [],
          task_list: [],
        } as T;
      }
      if (endpoint === '/store/roll_room_v2/join') {
        return {} as T;
      }
      return {} as T;
    },
  };
  return client as unknown as HeyboxClient;
}

test('PanelStore imports legacy config, redacts credentials, and syncs updates safely', () => {
  const dirs = createTempDirs();
  try {
    const legacyFile = path.join(dirs.privateDir, 'config.json');
    const store = new PanelStore({ privateDir: dirs.privateDir, stateDir: dirs.stateDir });
    store.upsertAccount(makeConfig('10001', '一号'));
    assert.equal(existsSync(legacyFile), true);

    store.upsertAccount(makeConfig('10002', '二号'));
    const accounts = store.listAccounts();
    assert.equal(accounts.length, 2);
    assert.equal('config' in accounts[0], false);
    assert.equal(JSON.stringify(accounts).includes('pkey-10001'), false);

    // Deleting 10002 should preserve legacy config.json (which belongs to 10001).
    assert.equal(store.deleteAccount('10002'), true);
    assert.equal(existsSync(legacyFile), true);

    // Deleting 10001 should remove matching legacy config.json.
    assert.equal(store.deleteAccount('10001'), true);
    assert.equal(existsSync(legacyFile), false);

    // Legacy config.json written externally is imported automatically.
    writeFileSync(legacyFile, JSON.stringify(makeConfig('10003', '导入账号')));
    const reloaded = new PanelStore({ privateDir: dirs.privateDir, stateDir: dirs.stateDir });
    assert.deepEqual(reloaded.listAccounts().map(item => item.id), ['10003']);
    const raw = JSON.parse(readFileSync(reloaded.accountsFile, 'utf8')) as Array<{ id: string }>;
    assert.equal(raw[0].id, '10003');
  } finally {
    dirs.cleanup();
  }
});

test('LoginChallengeManager supports SMS login with captcha and prevents ticket replay', async () => {
  const dirs = createTempDirs();
  try {
    const store = new PanelStore({ privateDir: dirs.privateDir, stateDir: dirs.stateDir });
    let sendCalls = 0;
    const manager = new LoginChallengeManager({
      store,
      prepare: async () => makeConfig('-1'),
      sendCode: async (_config, _phone, deps) => {
        sendCalls++;
        if (!deps?.captcha) {
          throw new HeyboxApiError('/account/get_login_code/', 'show_captcha', '', { appid: '194127603' });
        }
      },
      verifyCode: async (_config, _phone, code) => {
        assert.equal(code, '246810');
        return makeConfig('20001', '验证码新账号');
      },
    });

    const step1 = await manager.begin('13800138000');
    assert.equal(step1.status, 'captcha');
    if (step1.status !== 'captcha') assert.fail('expected captcha step');
    assert.equal(step1.appId, '194127603');

    const step2 = await manager.completeCaptcha(step1.challengeId, 'ticket-1', '@abc');
    assert.equal(step2.status, 'sent');
    assert.equal(sendCalls, 2);

    const step3 = await manager.verify(step1.challengeId, '246810');
    assert.equal(step3.status, 'authenticated');
    if (step3.status !== 'authenticated') assert.fail('expected authenticated');
    assert.equal(step3.account.id, '20001');
    assert.equal(store.listAccounts().length, 1);

    await assert.rejects(() => manager.verify(step1.challengeId, '246810'), /失效|过期/);
  } finally {
    dirs.cleanup();
  }
});

test('PanelService scheduler triggers once per Beijing day and HTTP server exposes panel APIs', async () => {
  const dirs = createTempDirs();
  let nowMs = Date.parse('2026-12-03T01:15:00Z'); // 09:15 Beijing time
  const store = new PanelStore({
    privateDir: dirs.privateDir,
    stateDir: dirs.stateDir,
    now: () => nowMs,
  });
  store.upsertAccount(makeConfig('30001', '活跃账号'));
  store.upsertAccount(makeConfig('30002', '暂停账号'));
  store.setAccountEnabled('30002', false);

  const service = new PanelService({
    store,
    now: () => nowMs,
    clientFactory: config => makeMockClient(config.session.heybox_id, nowMs),
  });
  const login = new LoginChallengeManager({ store, now: () => nowMs });
  const server = createPanelServer({ service, login, publicDir: resolvePublicDir() });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Heybox Daily 控制台/);

    const traversalRes = await fetch(`${baseUrl}/../package.json`);
    assert.equal(traversalRes.status, 404);

    const checkRes = await fetch(`${baseUrl}/api/accounts/30001/check`, { method: 'POST' });
    assert.equal(checkRes.status, 200);
    const checkBody = (await checkRes.json()) as { account: { lastCheck: { signed: boolean; coin: number } } };
    assert.equal(checkBody.account.lastCheck.signed, true);
    assert.equal(checkBody.account.lastCheck.coin, 300);

    const settingsRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scheduleEnabled: true, scheduleTime: '09:15' }),
    });
    assert.equal(settingsRes.status, 200);

    const ran = await service.tickScheduler();
    assert.equal(ran, true);
    // Should not fire twice on the same Beijing date.
    assert.equal(await service.tickScheduler(), false);

    const overviewRes = await fetch(`${baseUrl}/api/overview`);
    const overview = (await overviewRes.json()) as {
      beijingToday: string;
      history: Array<{ accountId: string; trigger: string; ok: boolean }>;
    };
    assert.equal(overview.beijingToday, beijingDate(nowMs));
    assert.equal(overview.history.length, 1);
    assert.equal(overview.history[0].accountId, '30001');
    assert.equal(overview.history[0].trigger, 'schedule');
    assert.equal(overview.history[0].ok, true);

    const activitiesRes = await fetch(`${baseUrl}/api/accounts/30001/activities`);
    assert.equal(activitiesRes.status, 200);
    const activitiesBody = (await activitiesRes.json()) as { activities: Array<{ id: string }> };
    assert.equal(activitiesBody.activities[0].id, '1001');

    const delRes = await fetch(`${baseUrl}/api/accounts/30002`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const delMissing = await fetch(`${baseUrl}/api/accounts/30002`, { method: 'DELETE' });
    assert.equal(delMissing.status, 404);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    dirs.cleanup();
  }
});
