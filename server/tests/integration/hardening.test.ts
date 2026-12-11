import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.ts';
import { LoginLimiter, hashSessionToken } from '../../src/auth.ts';
import { createSession } from '../../src/users.ts';
import { DIMENSIONS, MAX_MESSAGES_PER_DIMENSION, MAX_MOTS, TEXT_LIMITS } from '../../../src/types.ts';
import { signToken, validClaims } from '../sign-token.ts';
import {
  Client,
  PASSWORD,
  countSessions,
  createHarness,
  errorCode,
  findSessionSetCookie,
  type Harness,
} from './helpers.ts';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.pool.query('TRUNCATE users CASCADE');
});

async function loggedInAdmin(client: Client = h.client()): Promise<{ client: Client; id: string; email: string }> {
  const row = await h.makeUser({ email: 'admin@example.com', role: 'admin', name: 'Admin' });
  expect((await client.login(row.email)).status).toBe(200);
  return { client, id: row.id, email: row.email };
}

// ---------------------------------------------------------------------------
// B1：條件式建立 session
// ---------------------------------------------------------------------------
describe('createSession 的條件式寫入', () => {
  async function sessionCount(userId: string): Promise<number> {
    return countSessions(h.pool, userId);
  }

  it('帶入過期的雜湊（密碼已被換掉）：回傳 false 且不寫入', async () => {
    const user = await h.makeUser();
    const staleHash = user.password_hash!;
    await h.pool.query(`UPDATE users SET password_hash = 'scrypt$16384$8$1$aa$bb' WHERE id = $1`, [user.id]);
    expect(await createSession(h.pool, user.id, hashSessionToken('t1'), staleHash)).toBe(false);
    expect(await sessionCount(user.id)).toBe(0);
  });

  it('密碼被移除（NULL）後，帶舊雜湊也回傳 false', async () => {
    const user = await h.makeUser();
    await h.pool.query('UPDATE users SET password_hash = NULL WHERE id = $1', [user.id]);
    expect(await createSession(h.pool, user.id, hashSessionToken('t1'), user.password_hash!)).toBe(false);
    expect(await sessionCount(user.id)).toBe(0);
  });

  it('雜湊相符且啟用中：寫入並回傳 true', async () => {
    const user = await h.makeUser();
    expect(await createSession(h.pool, user.id, hashSessionToken('t1'), user.password_hash!)).toBe(true);
    expect(await sessionCount(user.id)).toBe(1);
  });

  it('停用中的使用者：不論帶不帶雜湊（Hub 登入不帶）都回傳 false', async () => {
    const user = await h.makeUser({ isActive: false });
    expect(await createSession(h.pool, user.id, hashSessionToken('t1'), user.password_hash!)).toBe(false);
    expect(await createSession(h.pool, user.id, hashSessionToken('t2'))).toBe(false);
    expect(await sessionCount(user.id)).toBe(0);
  });

  it('Hub 登入（不帶雜湊）：啟用中就寫入，即使沒有密碼', async () => {
    const user = await h.makeUser({ password: null });
    expect(await createSession(h.pool, user.id, hashSessionToken('t1'))).toBe(true);
    expect(await sessionCount(user.id)).toBe(1);
  });

  it('使用者已被刪除：回傳 false，不丟外鍵錯誤', async () => {
    const user = await h.makeUser();
    await h.pool.query('DELETE FROM users WHERE id = $1', [user.id]);
    expect(await createSession(h.pool, user.id, hashSessionToken('t1'), user.password_hash!)).toBe(false);
    expect(await createSession(h.pool, user.id, hashSessionToken('t2'))).toBe(false);
  });
});

describe('本人改密碼與進行中的登入並行', () => {
  it('改密碼提交後，用舊密碼進行中的登入不留下 session（只剩當下這個）', async () => {
    for (let i = 0; i < 20; i++) {
      const user = await h.makeUser();
      const me = h.client();
      expect((await me.login(user.email)).status).toBe(200);
      const gap = (i % 10) * 4;
      const [, change] = await Promise.all([
        (async () => {
          await new Promise((r) => setTimeout(r, gap));
          return h.client().login(user.email, PASSWORD);
        })(),
        me.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'brand-new-pass-1' }),
      ]);
      expect(change.status).toBe(204);
      // 改密碼提交之後，舊密碼的登入若還在進行，不得多出 session：剩下的只能是當下這一個。
      expect(await countSessions(h.pool, user.id), `round ${i}`).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------
// B2：scrypt 閘門、不合格 email
// ---------------------------------------------------------------------------
describe('登入的 scrypt 併發上限', () => {
  it('大量併發登入：多出的回 503 busy，不計入登入失敗次數；之後恢復正常', async () => {
    const limiter = new LoginLimiter();
    const app = createApp({ env: h.env, pool: h.pool, limiter });
    const real = await h.makeUser({ email: 'real@example.com' });
    const results = await Promise.all(
      Array.from({ length: 80 }, (_, i) => new Client(app).login(`flood${i}@example.com`, 'wrong-password-1')),
    );
    const statuses = results.map((r) => r.status);
    const busy = results.filter((r) => r.status === 503);
    const failed = results.filter((r) => r.status === 401);
    expect(busy.length).toBeGreaterThan(0);
    expect(busy.length + failed.length).toBe(80);
    for (const r of busy) {
      expect(await errorCode(r.clone())).toBe('busy');
      expect(((await r.json()) as { error: { message: string } }).error.message).toBe('系統忙碌中，請稍後再試。');
    }
    // 503 不計入失敗次數：限流表裡只有真的做過比對的 401
    expect(limiter.size, JSON.stringify(statuses)).toBe(failed.length);
    expect((await new Client(app).login(real.email)).status).toBe(200);
  });
});

describe('不合格的 email 登入', () => {
  it('含 NUL、超過長度、含空白、沒有 @：回 401 invalid_credentials，不查資料庫、不計入限流', async () => {
    const limiter = new LoginLimiter();
    const app = createApp({ env: h.env, pool: h.pool, limiter });
    const spy = vi.spyOn(h.pool, 'query');
    try {
      for (const email of ['a\u0000@b.c', `${'a'.repeat(251)}@b.c`, 'a b@c.d', 'no-at-sign', '', 'a@b@c', 'a\ud800@b.c']) {
        for (let i = 0; i < 7; i++) {
          const res = await new Client(app).login(email, 'whatever-password');
          expect(res.status, JSON.stringify(email)).toBe(401);
          expect(await errorCode(res)).toBe('invalid_credentials');
        }
      }
      expect(spy).not.toHaveBeenCalled();
      expect(limiter.size).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('密碼登入時帶著舊 session', () => {
  it('登入成功後舊 session 被刪除，只剩新的', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    const oldCookie = c.cookie!;
    expect(await countSessions(h.pool, user.id)).toBe(1);
    expect((await c.login(user.email)).status).toBe(200);
    expect(await countSessions(h.pool, user.id)).toBe(1);
    expect(c.cookie).not.toBe(oldCookie);
    const stale = h.client();
    stale.cookie = oldCookie;
    expect((await stale.get('/api/auth/me')).status).toBe(401);
  });

  it('密碼錯誤時不動舊 session', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    expect((await c.login(user.email, 'wrong-password-1')).status).toBe(401);
    expect((await c.get('/api/auth/me')).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// B3：UUID 大小寫
// ---------------------------------------------------------------------------
describe('管理端點的 id 大小寫', () => {
  it('大寫的自己 id 不能繞過 cannot_delete_self', async () => {
    const { client, id } = await loggedInAdmin();
    await h.makeUser({ email: 'b@example.com', role: 'admin' });
    const res = await client.delete(`/api/admin/users/${id.toUpperCase()}`);
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('cannot_delete_self');
    expect((await h.pool.query('SELECT 1 FROM users WHERE id = $1', [id])).rowCount).toBe(1);
  });

  it('大寫的他人 id：DELETE 與 PATCH 都正常', async () => {
    const { client } = await loggedInAdmin();
    const target = await h.makeUser({ email: 'target@example.com' });
    const patch = await client.patch(`/api/admin/users/${target.id.toUpperCase()}`, { name: 'Renamed' });
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as { user: { id: string; name: string } }).user).toMatchObject({ id: target.id, name: 'Renamed' });
    const del = await client.delete(`/api/admin/users/${target.id.toUpperCase()}`);
    expect(del.status).toBe(204);
    expect((await h.pool.query('SELECT 1 FROM users WHERE id = $1', [target.id])).rowCount).toBe(0);
  });

  it('大寫的自己 id 做 PATCH（改密碼）保留當下 session', async () => {
    const { client, id } = await loggedInAdmin();
    const res = await client.patch(`/api/admin/users/${id.toUpperCase()}`, { password: 'admin-new-pass-1' });
    expect(res.status).toBe(200);
    expect((await client.get('/api/auth/me')).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// B4：production 的 __Host- cookie
// ---------------------------------------------------------------------------
describe('production 的 session cookie', () => {
  let prod: Harness;
  beforeAll(async () => {
    prod = await createHarness({ NODE_ENV: 'production' });
  });
  afterAll(async () => {
    await prod.close();
  });

  function expectHostAttributes(line: string): void {
    expect(line.startsWith('__Host-motx_session=')).toBe(true);
    expect(line).toMatch(/;\s*Secure/i);
    expect(line).toMatch(/;\s*Path=\/(;|$)/i);
    expect(line).not.toMatch(/Domain=/i);
  }

  it('登入：名稱 __Host-motx_session，帶 Secure、Path=/、HttpOnly、SameSite=Lax，沒有 Domain', async () => {
    const user = await prod.makeUser();
    const c = prod.client();
    const res = await c.login(user.email);
    expect(res.status).toBe(200);
    const line = findSessionSetCookie(res)!;
    expectHostAttributes(line);
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/SameSite=Lax/i);
    expect(line).toMatch(/Max-Age=2592000/i);
    expect(c.cookie!.startsWith('__Host-motx_session=')).toBe(true);
    expect((await c.get('/api/auth/me')).status).toBe(200);
  });

  it('只認 __Host- 那個名稱：同名的 motx_session 不算登入', async () => {
    const user = await prod.makeUser();
    const c = prod.client();
    await c.login(user.email);
    const value = c.cookie!.split('=')[1]!;
    const plain = prod.client();
    plain.cookie = `motx_session=${value}`;
    expect((await plain.get('/api/auth/me')).status).toBe(401);
  });

  it('登出：清除用的 Set-Cookie 也帶 Secure 與 Path=/，且沒有 Domain', async () => {
    const user = await prod.makeUser();
    const c = prod.client();
    await c.login(user.email);
    const res = await c.post('/api/auth/logout');
    expect(res.status).toBe(204);
    const line = findSessionSetCookie(res)!;
    expectHostAttributes(line);
    expect(line).toMatch(/Max-Age=0|Expires=/i);
    expect(await countSessions(prod.pool, user.id)).toBe(0);
  });

  it('Hub 登入失敗：清除用的 Set-Cookie 也帶 Secure 與 Path=/', async () => {
    const res = await prod.client().get('/sso/callback?sso_token=garbage');
    expect(res.status).toBe(302);
    const line = findSessionSetCookie(res)!;
    expectHostAttributes(line);
    expect(line).toMatch(/Max-Age=0|Expires=/i);
  });

  it('Hub 登入成功：發的是 __Host- cookie', async () => {
    const user = await prod.makeUser();
    const res = await prod.client().get(`/sso/callback?sso_token=${encodeURIComponent(signToken(validClaims(Math.floor(Date.now() / 1000), { email: user.email })))}`);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/');
    expectHostAttributes(findSessionSetCookie(res)!);
  });
});

describe('非 production 的 cookie 名稱', () => {
  it('維持 motx_session，不帶 __Host- 前綴', async () => {
    const user = await h.makeUser();
    const res = await h.client().login(user.email);
    expect(findSessionSetCookie(res)!.startsWith('motx_session=')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// B5／B6：畫布文字正規化與大小
// ---------------------------------------------------------------------------
function fullState(fill: (limit: number, tag: string) => string): Record<string, unknown> {
  const brandMessages = DIMENSIONS.flatMap((dimension, d) =>
    Array.from({ length: MAX_MESSAGES_PER_DIMENSION }, (_, i) => ({
      id: `msg-${d}-${i}`,
      dimension,
      text: fill(TEXT_LIMITS.messageText, `m${d}${i}`),
    })),
  );
  const mots = Array.from({ length: MAX_MOTS }, (_, i) => ({
    id: `mot-${i}`,
    dimension: DIMENSIONS[i % DIMENSIONS.length]!,
    elementWho: fill(TEXT_LIMITS.motText, `w${i}`),
    elementContext: fill(TEXT_LIMITS.motText, `c${i}`),
    elementFeeling: fill(TEXT_LIMITS.motText, `f${i}`),
    peakEndTag: '最高',
    linkedMessageId: '',
    cognitiveSystem: '系統一',
    emotionalMotive: '五感刺激快樂',
    growthType: '增量',
  }));
  const x3Canvas: Record<string, string> = {};
  for (let n = 1; n <= 26; n++) x3Canvas[String(n)] = fill(TEXT_LIMITS.x3Cell, `x${n}`);
  return {
    brandName: fill(TEXT_LIMITS.brandName, 'brand'),
    targetAudience: { description: fill(TEXT_LIMITS.taDescription, 'ta'), type: '小紅' },
    brandMessages,
    mots,
    x3Canvas,
    x3SelectedMotId: 'mot-0',
  };
}

describe('畫布文字正規化（整合）', () => {
  it('NUL 與孤立代理對：PUT 回 200，GET 回來 NUL 已移除、孤立代理對變成 U+FFFD', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    const state = fullState((limit) => '字'.repeat(Math.min(limit, 3)));
    state.brandName = 'a\u0000b\ud800c';
    (state.x3Canvas as Record<string, string>)['3'] = '\udc00\u0000\ud83d';
    const put = await c.put('/api/canvas', { state });
    expect(put.status).toBe(200);
    const read = (await (await c.get('/api/canvas')).json()) as { state: { brandName: string; x3Canvas: Record<string, string> } };
    expect(read.state.brandName).toBe('ab�c');
    expect(read.state.x3Canvas['3']).toBe('��');
  });
});

describe('畫布本文上限', () => {
  it('每個文字欄位都用中文字填到上限（超過 256 KB）：PUT 回 200，GET 回來內容相同', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    const state = fullState((limit, tag) => `${tag}${'字'.repeat(limit - tag.length)}`);
    const bytes = Buffer.byteLength(JSON.stringify({ state }), 'utf8');
    expect(bytes).toBeGreaterThan(256 * 1024);
    expect(bytes).toBeLessThan(1024 * 1024);
    const put = await c.put('/api/canvas', { state });
    expect(put.status).toBe(200);
    const read = (await (await c.get('/api/canvas')).json()) as { state: unknown };
    expect(read.state).toEqual(state);
  });

  it('超過 1 MiB 回 413；其他路由仍維持 256 KB', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    const huge = await c.request('PUT', '/api/canvas', {
      raw: JSON.stringify({ state: { brandName: 'x'.repeat(1024 * 1024 + 1) } }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(huge.status).toBe(413);
    expect(await errorCode(huge)).toBe('payload_too_large');

    const other = await c.request('POST', '/api/auth/change-password', {
      raw: JSON.stringify({ currentPassword: 'x'.repeat(300 * 1024), newPassword: 'y' }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(other.status).toBe(413);
  });
});

// ---------------------------------------------------------------------------
// B7：notFound 用解碼後的路徑
// ---------------------------------------------------------------------------
describe('未知路徑', () => {
  it('百分比編碼的 /api、/sso、/healthz 也不會落到 SPA', async () => {
    const c = h.client();
    const api = await c.get('/%61pi/nope');
    expect(api.status).toBe(404);
    expect(api.headers.get('Content-Type')).toMatch(/json/);
    expect(await errorCode(api)).toBe('not_found');
    expect((await c.get('/%41pi/nope')).status).not.toBe(200); // 大寫 A 不是 /api，但在沒有 dist 時一樣不是 200
    for (const path of ['/%73so/x', '/%68ealthz/x', '/%61pi', '/sso/%78']) {
      const res = await c.get(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get('Content-Type') ?? '', path).not.toMatch(/html/);
    }
  });
});
