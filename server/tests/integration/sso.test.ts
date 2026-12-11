import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_HUB_SECRET, signToken, validClaims } from '../sign-token.ts';
import { countSessions, createHarness, type Harness } from './helpers.ts';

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

const now = () => Math.floor(Date.now() / 1000);
const ticket = (email: string, overrides: Record<string, unknown> = {}) => signToken(validClaims(now(), { email, ...overrides }));
const callback = (token: string) => `/sso/callback?sso_token=${encodeURIComponent(token)}`;

function expectSsoHeaders(res: Response): void {
  expect(res.headers.get('Cache-Control')).toBe('no-store');
  expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
}

describe('/sso/callback', () => {
  it('未設密鑰回 404 且沒有 Set-Cookie（空白或前後帶空白也一樣）', async () => {
    for (const secret of ['', '   ', `${TEST_HUB_SECRET}\n`]) {
      const off = await createHarness({ HUB_JWT_SECRET: secret });
      try {
        const user = await off.makeUser({ email: 'sso@example.com' });
        const c = off.client();
        const res = await c.get(callback(signToken(validClaims(now(), { email: user.email }), TEST_HUB_SECRET)));
        expect(res.status).toBe(404);
        expect(res.headers.getSetCookie()).toEqual([]);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
      } finally {
        await off.close();
      }
    }
  });

  it('合法票證 → 302 / 並建立 session；姓名與角色以 MOTX 為準', async () => {
    const user = await h.makeUser({ email: 'sso@example.com', name: 'MOTX 姓名', role: 'user' });
    const c = h.client();
    const res = await c.get(callback(ticket('SSO@example.com', { name: 'Hub 姓名', role: 'admin' })));
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/');
    expectSsoHeaders(res);
    const cookie = res.headers.getSetCookie().find((l) => l.startsWith('motx_session='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(await countSessions(h.pool, user.id)).toBe(1);
    const me = (await (await c.get('/api/auth/me')).json()) as { user: { name: string; role: string } };
    expect(me.user).toMatchObject({ name: 'MOTX 姓名', role: 'user' });
    const row = await h.pool.query('SELECT last_login_at FROM users WHERE id = $1', [user.id]);
    expect(row.rows[0].last_login_at).not.toBeNull();
  });

  it('沒有密碼的帳號也可以經 Hub 登入', async () => {
    await h.makeUser({ email: 'nopw@example.com', password: null });
    const res = await h.client().get(callback(ticket('nopw@example.com')));
    expect(res.headers.get('Location')).toBe('/');
  });

  it('壞票 → 302 /?sso=invalid，且不建立 session', async () => {
    const user = await h.makeUser({ email: 'sso@example.com' });
    const bad = [
      signToken(validClaims(now(), { email: user.email }), 'wrong-secret'),
      ticket(user.email, { aud: 'wiwi-inout-scan' }),
      ticket(user.email, { exp: now() - 100, iat: now() - 160 }),
      'garbage',
    ];
    for (const token of bad) {
      const res = await h.client().get(callback(token));
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe('/?sso=invalid');
      expectSsoHeaders(res);
    }
    expect((await h.client().get('/sso/callback')).headers.get('Location')).toBe('/?sso=invalid');
    expect(await countSessions(h.pool, user.id)).toBe(0);
  });

  it('sso_token 出現兩次 → invalid（即使兩張都合法）', async () => {
    const user = await h.makeUser({ email: 'sso@example.com' });
    const t = ticket(user.email);
    const res = await h.client().get(`/sso/callback?sso_token=${encodeURIComponent(t)}&sso_token=${encodeURIComponent(t)}`);
    expect(res.headers.get('Location')).toBe('/?sso=invalid');
    expect(await countSessions(h.pool, user.id)).toBe(0);
  });

  it('email 查無帳號或帳號停用 → 302 /?sso=no_account；不自動建帳號', async () => {
    await h.makeUser({ email: 'off@example.com', isActive: false });
    for (const email of ['ghost@example.com', 'off@example.com']) {
      const res = await h.client().get(callback(ticket(email)));
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe('/?sso=no_account');
      expectSsoHeaders(res);
    }
    expect((await h.pool.query('SELECT 1 FROM users')).rowCount).toBe(1);
  });

  it('失敗時瀏覽器原本的 session 也被結束（invalid 與 no_account 都是）', async () => {
    const user = await h.makeUser({ email: 'sso@example.com' });
    for (const token of ['garbage', ticket('ghost@example.com')]) {
      const c = h.client();
      await c.login(user.email);
      expect((await c.get('/api/auth/me')).status).toBe(200);
      const res = await c.get(callback(token));
      expect(res.status).toBe(302);
      const cleared = res.headers.getSetCookie().find((l) => l.startsWith('motx_session='))!;
      expect(cleared).toMatch(/Max-Age=0|Expires=/i);
      expect(await countSessions(h.pool, user.id)).toBe(0);
      expect((await c.get('/api/auth/me')).status).toBe(401);
    }
  });

  it('成功時也會結束瀏覽器原本的 session，換成新的', async () => {
    const a = await h.makeUser({ email: 'a@example.com' });
    const b = await h.makeUser({ email: 'b@example.com' });
    const c = h.client();
    await c.login(a.email);
    await c.get(callback(ticket(b.email)));
    expect(await countSessions(h.pool, a.id)).toBe(0);
    expect(await countSessions(h.pool, b.id)).toBe(1);
    expect(((await (await c.get('/api/auth/me')).json()) as { user: { email: string } }).user.email).toBe(b.email);
  });

  it('資料庫出錯時導向 /?sso=invalid 而不是 500，且 log 不含票證或 email', async () => {
    const user = await h.makeUser({ email: 'sso@example.com' });
    const token = ticket(user.email);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const spy = vi.spyOn(h.pool, 'query').mockRejectedValue(new Error('db down'));
    try {
      const res = await h.client().get(callback(token));
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toBe('/?sso=invalid');
    } finally {
      spy.mockRestore();
    }
    await h.client().get(callback(ticket(user.email)));
    const printed = JSON.stringify([...warn.mock.calls, ...error.mock.calls, ...log.mock.calls]);
    warn.mockRestore();
    error.mockRestore();
    log.mockRestore();
    expect(printed).not.toContain(token);
    expect(printed).not.toContain(user.email);
    expect(printed).not.toContain(TEST_HUB_SECRET);
    expect(printed).toContain('hub-sso');
  });

  it('不接受 next／redirect 參數：Location 永遠是相對路徑 /', async () => {
    const user = await h.makeUser({ email: 'sso@example.com' });
    const res = await h.client().get(`${callback(ticket(user.email))}&next=https://evil.example.com&redirect=//evil.example.com`);
    expect(res.headers.get('Location')).toBe('/');
  });
});
