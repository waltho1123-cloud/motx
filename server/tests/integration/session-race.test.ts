import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countSessions, createHarness, PASSWORD, type Client, type Harness } from './helpers.ts';

/**
 * 登入（讀雜湊 → scrypt 比對 → 建立 session）與「讓憑證失效」的管理動作並行時，
 * 管理動作一旦提交，用舊憑證進行中的登入不得留下有效 session。
 */
let h: Harness;
let admin: Client;

beforeAll(async () => {
  h = await createHarness();
  const adminUser = await h.makeUser({ email: 'race-admin@example.com', role: 'admin' });
  admin = h.client();
  expect((await admin.login(adminUser.email)).status).toBe(200);
});
afterAll(async () => {
  await h.close();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type Action = 'reset' | 'remove' | 'deactivate' | 'delete';

function adminAction(action: Action, userId: string): Promise<Response> {
  const url = `/api/admin/users/${userId}`;
  switch (action) {
    case 'reset':
      return admin.patch(url, { password: 'brand-new-pass-9' });
    case 'remove':
      return admin.patch(url, { password: null });
    case 'deactivate':
      return admin.patch(url, { isActive: false });
    case 'delete':
      return admin.delete(url);
  }
}

const ROUNDS = 40;

describe('登入與憑證失效並行', () => {
  for (const action of ['reset', 'remove', 'deactivate', 'delete'] as const) {
    it(`${action}：${ROUNDS} 輪、起始時間錯開 0～57 毫秒，結束後 session 數為 0`, async () => {
      const bad: string[] = [];
      for (let i = 0; i < ROUNDS; i++) {
        const user = await h.makeUser();
        const gap = (i % 20) * 3;
        const loginFirst = i < 20;
        const [loginRes, actionRes] = await Promise.all([
          (async () => {
            if (!loginFirst) await sleep(gap);
            return h.client().login(user.email, PASSWORD);
          })(),
          (async () => {
            if (loginFirst) await sleep(gap);
            return adminAction(action, user.id);
          })(),
        ]);
        const stray = await countSessions(h.pool, user.id);
        if (stray !== 0 || ![200, 401].includes(loginRes.status) || ![200, 204].includes(actionRes.status)) {
          bad.push(`round ${i} gap=${gap} loginFirst=${loginFirst} sessions=${stray} login=${loginRes.status} action=${actionRes.status}`);
        }
      }
      expect(bad, bad.join('\n')).toEqual([]);
    });
  }
});
