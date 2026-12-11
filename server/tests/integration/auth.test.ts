import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LoginLimiter, hashSessionToken } from '../../src/auth.ts';
import { createApp } from '../../src/app.ts';
import { Client, ORIGIN, PASSWORD, countSessions, createHarness, errorCode, findSessionSetCookie, type Harness } from './helpers.ts';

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

describe('登入與登出', () => {
  it('登入成功拿到 cookie，屬性正確；me 回使用者；登出後 me 回 401', async () => {
    const user = await h.makeUser({ email: 'alice@example.com', name: 'Alice' });
    const c = h.client();
    const res = await c.login('Alice@Example.com ');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      user: { id: user.id, email: 'alice@example.com', name: 'Alice', role: 'user', hasPassword: true },
    });
    const setCookie = res.headers.getSetCookie().find((l) => l.startsWith('motx_session='))!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).toMatch(/Max-Age=2592000/);
    expect(setCookie).not.toMatch(/Secure/i);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const me = await c.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(((await me.json()) as { user: { email: string } }).user.email).toBe('alice@example.com');

    const row = await h.pool.query('SELECT last_login_at FROM users WHERE id = $1', [user.id]);
    expect(row.rows[0].last_login_at).not.toBeNull();

    const savedCookie = c.cookie!;
    const out = await c.post('/api/auth/logout');
    expect(out.status).toBe(204);
    expect((await c.get('/api/auth/me')).status).toBe(401);
    // 即使有人保留了舊 cookie，伺服器端 session 也已刪除
    const replay = h.client();
    replay.cookie = savedCookie;
    expect((await replay.get('/api/auth/me')).status).toBe(401);
  });

  it('資料庫只存 token 的雜湊，不存原值', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    const token = c.cookie!.split('=')[1]!;
    const rows = await h.pool.query('SELECT token_hash FROM sessions WHERE user_id = $1', [user.id]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].token_hash).not.toBe(token);
    expect(rows.rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('production 時 cookie 帶 Secure', async () => {
    const prod = await createHarness({ NODE_ENV: 'production' });
    try {
      const user = await prod.makeUser();
      const res = await prod.client().login(user.email);
      expect(findSessionSetCookie(res)).toMatch(/^__Host-motx_session=.*Secure/i);
    } finally {
      await prod.close();
    }
  });

  it('帳號不存在、停用、沒有密碼、密碼錯，都回同一個 401 invalid_credentials', async () => {
    await h.makeUser({ email: 'ok@example.com' });
    await h.makeUser({ email: 'off@example.com', isActive: false });
    await h.makeUser({ email: 'nopw@example.com', password: null });
    const bodies: string[] = [];
    for (const [email, password] of [
      ['ghost@example.com', PASSWORD],
      ['off@example.com', PASSWORD],
      ['nopw@example.com', PASSWORD],
      ['ok@example.com', 'wrong-password-x'],
    ] as const) {
      const res = await h.client().login(email, password);
      expect(res.status).toBe(401);
      bodies.push(JSON.stringify(await res.json()));
    }
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0]!).error.code).toBe('invalid_credentials');
  });

  it('欄位缺少或型別不對回 400 bad_request', async () => {
    const c = h.client();
    for (const body of [{}, { email: 'a@b.c' }, { email: 1, password: 'x' }, [1]]) {
      const res = await c.post('/api/auth/login', body);
      expect(res.status).toBe(400);
      expect(await errorCode(res)).toBe('bad_request');
    }
  });

  it('同一 email 失敗 5 次後第 6 次回 429（即使密碼正確），不論帳號存不存在', async () => {
    await h.makeUser({ email: 'lock@example.com' });
    const c = h.client();
    for (let i = 0; i < 5; i++) expect((await c.login('lock@example.com', 'wrong-password-x')).status).toBe(401);
    const blocked = await c.login('lock@example.com');
    expect(blocked.status).toBe(429);
    expect(await errorCode(blocked)).toBe('too_many_attempts');
    for (let i = 0; i < 5; i++) await c.login('ghost@example.com', 'x');
    expect((await c.login('ghost@example.com', 'x')).status).toBe(429);
  });

  it('成功登入會歸零失敗次數', async () => {
    await h.makeUser({ email: 'reset@example.com' });
    const c = h.client();
    for (let i = 0; i < 4; i++) await c.login('reset@example.com', 'wrong-password-x');
    expect((await c.login('reset@example.com')).status).toBe(200);
    for (let i = 0; i < 4; i++) expect((await c.login('reset@example.com', 'wrong-password-x')).status).toBe(401);
  });

  it('注入的限流器可用：已鎖定時直接 429', async () => {
    const limiter = new LoginLimiter(1, 60_000, 10);
    const app = createApp({ env: h.env, pool: h.pool, limiter });
    await h.makeUser({ email: 'inj@example.com' });
    const c = new Client(app);
    await c.login('inj@example.com', 'wrong-password-x');
    expect((await c.login('inj@example.com')).status).toBe(429);
  });

  it('logout 未登入也回 204', async () => {
    expect((await h.client().post('/api/auth/logout')).status).toBe(204);
  });

  it('auth/config 回 hubLoginUrl', async () => {
    const res = await h.client().get('/api/auth/config');
    expect(await res.json()).toEqual({ hubLoginUrl: null });
    const withHub = await createHarness({ HUB_LOGIN_URL: 'https://hub.example.com/launch/motx-app' });
    try {
      const res2 = await withHub.client().get('/api/auth/config');
      expect(await res2.json()).toEqual({ hubLoginUrl: 'https://hub.example.com/launch/motx-app' });
    } finally {
      await withHub.close();
    }
  });
});

describe('共通規則', () => {
  it('healthz 回 200；所有回應帶安全標頭；API 回 no-store', async () => {
    const res = await h.client().get('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Referrer-Policy')).toBe('same-origin');
    const api = await h.client().get('/api/auth/me');
    expect(api.status).toBe(401);
    expect(api.headers.get('Cache-Control')).toBe('no-store');
    expect(api.headers.get('Content-Type')).toMatch(/application\/json/);
  });

  it('未登入打需要登入的端點回 401 unauthenticated', async () => {
    const c = h.client();
    for (const [method, path] of [
      ['GET', '/api/auth/me'],
      ['GET', '/api/canvas'],
      ['GET', '/api/admin/users'],
    ] as const) {
      const res = await c.request(method, path);
      expect(res.status).toBe(401);
      expect(await errorCode(res)).toBe('unauthenticated');
    }
  });

  it('非 GET 請求缺 X-Requested-With 回 403 csrf', async () => {
    const res = await h.client().post('/api/auth/logout', undefined, { csrf: false, headers: { Origin: ORIGIN } });
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('csrf');
  });

  it('Origin 不符回 403 bad_origin；沒有 Origin 標頭則放行', async () => {
    const bad = await h.client().post('/api/auth/logout', undefined, { headers: { Origin: 'https://evil.example.com' } });
    expect(bad.status).toBe(403);
    expect(await errorCode(bad)).toBe('bad_origin');
    const none = await h.client().request('POST', '/api/auth/logout', { csrf: false, headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    expect(none.status).toBe(204);
  });

  it('非 production 另外接受 Vite 的 localhost:5173', async () => {
    const res = await h.client().post('/api/auth/logout', undefined, { headers: { Origin: 'http://localhost:5173' } });
    expect(res.status).toBe(204);
  });

  it('非 production 也接受本機伺服器自己的 port（直接開 npm start 時瀏覽器送的 Origin）', async () => {
    const own = await h.client().post('/api/auth/logout', undefined, { headers: { Origin: `http://localhost:${h.env.PORT}` } });
    expect(own.status).toBe(204);
    const other = await h.client().post('/api/auth/logout', undefined, { headers: { Origin: 'http://localhost:9' } });
    expect(other.status).toBe(403);
  });

  it('production 不接受 localhost:5173，也不接受本機伺服器自己的 port', async () => {
    const prod = await createHarness({ NODE_ENV: 'production' });
    try {
      const res = await prod.client().post('/api/auth/logout', undefined, { headers: { Origin: 'http://localhost:5173' } });
      expect(res.status).toBe(403);
      const own = await prod.client().post('/api/auth/logout', undefined, { headers: { Origin: `http://localhost:${prod.env.PORT}` } });
      expect(own.status).toBe(403);
    } finally {
      await prod.close();
    }
  });

  it('Content-Type 不是 JSON 回 415；壞 JSON 回 400；本文過大回 413', async () => {
    const c = h.client();
    const wrongType = await c.request('POST', '/api/auth/login', { raw: '{}', headers: { 'Content-Type': 'text/plain' } });
    expect(wrongType.status).toBe(415);
    expect(await errorCode(wrongType)).toBe('unsupported_media_type');
    const badJson = await c.request('POST', '/api/auth/login', { raw: '{nope', headers: { 'Content-Type': 'application/json' } });
    expect(badJson.status).toBe(400);
    expect(await errorCode(badJson)).toBe('bad_request');
    const big = await c.request('POST', '/api/auth/login', {
      raw: JSON.stringify({ email: 'a@b.c', password: 'x'.repeat(300 * 1024) }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(big.status).toBe(413);
    expect(await errorCode(big)).toBe('payload_too_large');
  });

  it('未知的 /api 路徑回 404 JSON', async () => {
    const res = await h.client().get('/api/nope');
    expect(res.status).toBe(404);
    expect(await errorCode(res)).toBe('not_found');
  });
});

describe('自己改密碼', () => {
  it('目前密碼錯回 401；成功後其他 session 失效、當下這個仍有效', async () => {
    const user = await h.makeUser({ email: 'pw@example.com' });
    const a = h.client();
    const b = h.client();
    await a.login(user.email);
    await b.login(user.email);

    const wrong = await a.post('/api/auth/change-password', { currentPassword: 'not-the-password', newPassword: 'brand-new-pass-1' });
    expect(wrong.status).toBe(401);
    expect(await errorCode(wrong)).toBe('invalid_credentials');

    const ok = await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'brand-new-pass-1' });
    expect(ok.status).toBe(204);
    expect((await a.get('/api/auth/me')).status).toBe(200);
    expect((await b.get('/api/auth/me')).status).toBe(401);
    expect(await countSessions(h.pool, user.id)).toBe(1);

    expect((await h.client().login(user.email, PASSWORD)).status).toBe(401);
    expect((await h.client().login(user.email, 'brand-new-pass-1')).status).toBe(200);
  });

  it('新密碼不合規定回 400 invalid_password；沒有密碼的帳號回 400 no_password', async () => {
    const user = await h.makeUser({ email: 'pw2@example.com' });
    const a = h.client();
    await a.login(user.email);
    const short = await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'short' });
    expect(short.status).toBe(400);
    expect(await errorCode(short)).toBe('invalid_password');
    const same = await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'PW2@example.com' });
    expect(same.status).toBe(400);
    expect(await errorCode(same)).toBe('invalid_password');

    const hubOnly = await h.makeUser({ email: 'hubonly@example.com', password: null });
    // 沒有密碼的帳號無法密碼登入，直接建立 session 模擬經 Hub 登入的使用者
    await h.pool.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [
      hashSessionToken('hub-session-token'),
      hubOnly.id,
    ]);
    const hub = h.client();
    hub.cookie = 'motx_session=hub-session-token';
    const res = await hub.post('/api/auth/change-password', { currentPassword: 'x', newPassword: 'brand-new-pass-1' });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('no_password');
  });

  it('目前密碼連續錯誤會被限流（429）', async () => {
    const user = await h.makeUser({ email: 'pw3@example.com' });
    const a = h.client();
    await a.login(user.email);
    for (let i = 0; i < 5; i++) {
      expect((await a.post('/api/auth/change-password', { currentPassword: 'wrong-password-x', newPassword: 'brand-new-pass-1' })).status).toBe(401);
    }
    const res = await a.post('/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'brand-new-pass-1' });
    expect(res.status).toBe(429);
  });
});

describe('session 有效條件', () => {
  it('過期的 session 無效', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    await h.pool.query(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [user.id]);
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  it('角色以資料庫為準：被降級後立刻無法使用管理端點', async () => {
    const admin = await h.makeUser({ role: 'admin' });
    const c = h.client();
    await c.login(admin.email);
    expect((await c.get('/api/admin/users')).status).toBe(200);
    await h.pool.query(`UPDATE users SET role = 'user' WHERE id = $1`, [admin.id]);
    expect((await c.get('/api/admin/users')).status).toBe(403);
  });
});
