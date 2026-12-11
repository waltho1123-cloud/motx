import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { deleteUser } from '../../src/users.ts';
import { PASSWORD, countSessions, createHarness, errorCode, type Client, type Harness } from './helpers.ts';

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

async function loggedInAdmin(email = 'admin@example.com'): Promise<{ client: Client; id: string }> {
  const row = await h.makeUser({ email, role: 'admin', name: 'Admin' });
  const client = h.client();
  expect((await client.login(email)).status).toBe(200);
  return { client, id: row.id };
}

describe('權限', () => {
  it('非 admin 打 /api/admin/users 回 403 forbidden；未登入回 401', async () => {
    const user = await h.makeUser({ email: 'plain@example.com' });
    const c = h.client();
    await c.login(user.email);
    for (const res of [
      await c.get('/api/admin/users'),
      await c.post('/api/admin/users', { email: 'x@example.com', name: 'X', role: 'user' }),
      await c.patch(`/api/admin/users/${user.id}`, { role: 'admin' }),
      await c.delete(`/api/admin/users/${user.id}`),
    ]) {
      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe('forbidden');
    }
    const anon = await h.client().get('/api/admin/users');
    expect(anon.status).toBe(401);
  });
});

describe('新增與列表', () => {
  it('新增（含密碼）後可用該密碼登入；列表依建立時間由舊到新，且不含密碼雜湊', async () => {
    const { client } = await loggedInAdmin();
    const res = await client.post('/api/admin/users', { email: ' New@Example.com ', name: ' 新人 ', role: 'user', password: 'new-user-pass-1' });
    expect(res.status).toBe(201);
    const created = ((await res.json()) as { user: Record<string, unknown> }).user;
    expect(created).toMatchObject({ email: 'new@example.com', name: '新人', role: 'user', hasPassword: true, isActive: true, lastLoginAt: null });
    expect(typeof created.createdAt).toBe('string');
    expect(JSON.stringify(created)).not.toMatch(/scrypt|password_hash/);

    expect((await h.client().login('new@example.com', 'new-user-pass-1')).status).toBe(200);

    const list = (await (await client.get('/api/admin/users')).json()) as { users: { email: string }[] };
    expect(list.users.map((u) => u.email)).toEqual(['admin@example.com', 'new@example.com']);
    expect(JSON.stringify(list)).not.toMatch(/scrypt|password_hash/);
  });

  it('省略 password＝沒有密碼，無法密碼登入', async () => {
    const { client } = await loggedInAdmin();
    const res = await client.post('/api/admin/users', { email: 'hub@example.com', name: 'Hub 使用者', role: 'user' });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { user: { hasPassword: boolean } }).user.hasPassword).toBe(false);
    expect((await h.client().login('hub@example.com', 'anything-at-all')).status).toBe(401);
  });

  it('email 重複回 409 email_taken（大小寫不分）', async () => {
    const { client } = await loggedInAdmin();
    const res = await client.post('/api/admin/users', { email: 'ADMIN@example.com', name: 'Dup', role: 'user' });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('email_taken');
  });

  it('欄位不合規定回 400 對應代碼', async () => {
    const { client } = await loggedInAdmin();
    const cases: [Record<string, unknown>, string][] = [
      [{ email: 'bad', name: 'N', role: 'user' }, 'invalid_email'],
      [{ name: 'N', role: 'user' }, 'invalid_email'],
      [{ email: 'a@b.c', name: '  ', role: 'user' }, 'invalid_name'],
      [{ email: 'a@b.c', name: 'N', role: 'root' }, 'invalid_role'],
      [{ email: 'a@b.c', name: 'N', role: 'user', password: 'short' }, 'invalid_password'],
      [{ email: 'a@b.c', name: 'N', role: 'user', password: 'a@b.c' }, 'invalid_password'],
    ];
    for (const [body, code] of cases) {
      const res = await client.post('/api/admin/users', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await errorCode(res)).toBe(code);
    }
  });
});

describe('修改', () => {
  it('修改姓名、email、角色', async () => {
    const { client } = await loggedInAdmin();
    const target = await h.makeUser({ email: 'target@example.com' });
    const res = await client.patch(`/api/admin/users/${target.id}`, { name: '改名', email: 'Renamed@Example.com', role: 'admin' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: Record<string, unknown> }).user).toMatchObject({ name: '改名', email: 'renamed@example.com', role: 'admin' });
  });

  it('email 改成別人的回 409；不存在的 id 回 404；格式錯的 id 也回 404', async () => {
    const { client } = await loggedInAdmin();
    const target = await h.makeUser({ email: 'target@example.com' });
    const dup = await client.patch(`/api/admin/users/${target.id}`, { email: 'admin@example.com' });
    expect(dup.status).toBe(409);
    expect(await errorCode(dup)).toBe('email_taken');
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
      const res = await client.patch(`/api/admin/users/${id}`, { name: 'x' });
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe('not_found');
    }
  });

  it('停用後該使用者原有 session 立刻失效，且無法登入；重新啟用後可再登入', async () => {
    const { client } = await loggedInAdmin();
    const target = await h.makeUser({ email: 'target@example.com' });
    const victim = h.client();
    await victim.login(target.email);
    expect((await victim.get('/api/auth/me')).status).toBe(200);

    const off = await client.patch(`/api/admin/users/${target.id}`, { isActive: false });
    expect(off.status).toBe(200);
    expect(await countSessions(h.pool, target.id)).toBe(0);
    expect((await victim.get('/api/auth/me')).status).toBe(401);
    expect((await h.client().login(target.email)).status).toBe(401);

    await client.patch(`/api/admin/users/${target.id}`, { isActive: true });
    expect((await h.client().login(target.email)).status).toBe(200);
  });

  it('設定密碼：舊密碼失效、原有 session 立刻失效；移除密碼後無法密碼登入', async () => {
    const { client } = await loggedInAdmin();
    const target = await h.makeUser({ email: 'target@example.com' });
    const victim = h.client();
    await victim.login(target.email);

    const set = await client.patch(`/api/admin/users/${target.id}`, { password: 'admin-set-pass-1' });
    expect(set.status).toBe(200);
    expect((await victim.get('/api/auth/me')).status).toBe(401);
    expect((await h.client().login(target.email, PASSWORD)).status).toBe(401);
    const again = h.client();
    expect((await again.login(target.email, 'admin-set-pass-1')).status).toBe(200);

    const removed = await client.patch(`/api/admin/users/${target.id}`, { password: null });
    expect(removed.status).toBe(200);
    expect(((await removed.json()) as { user: { hasPassword: boolean } }).user.hasPassword).toBe(false);
    expect((await again.get('/api/auth/me')).status).toBe(401);
    expect((await h.client().login(target.email, 'admin-set-pass-1')).status).toBe(401);
  });

  it('密碼不合規定回 400；密碼不得等於「修改後」的 email', async () => {
    const { client } = await loggedInAdmin();
    const target = await h.makeUser({ email: 'target@example.com' });
    const short = await client.patch(`/api/admin/users/${target.id}`, { password: 'short' });
    expect(short.status).toBe(400);
    expect(await errorCode(short)).toBe('invalid_password');
    const res = await client.patch(`/api/admin/users/${target.id}`, { email: 'newmail@example.com', password: 'newmail@example.com' });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('invalid_password');
  });

  it('管理員替自己改密碼時保留當下這個 session，其餘刪除', async () => {
    const { client, id } = await loggedInAdmin();
    const other = h.client();
    await other.login('admin@example.com');
    const res = await client.patch(`/api/admin/users/${id}`, { password: 'admin-new-pass-1' });
    expect(res.status).toBe(200);
    expect((await client.get('/api/auth/me')).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(401);
  });

  it('欄位型別錯誤回 400', async () => {
    const { client } = await loggedInAdmin();
    const target = await h.makeUser();
    const cases: [Record<string, unknown>, string][] = [
      [{ isActive: 'yes' }, 'bad_request'],
      [{ role: 'root' }, 'invalid_role'],
      [{ name: 5 }, 'invalid_name'],
    ];
    for (const [body, code] of cases) {
      const res = await client.patch(`/api/admin/users/${target.id}`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await errorCode(res)).toBe(code);
    }
  });
});

describe('最後一個啟用中的 admin', () => {
  it('不能被降級或停用（409 last_admin）', async () => {
    const { client, id } = await loggedInAdmin();
    for (const res of [
      await client.patch(`/api/admin/users/${id}`, { role: 'user' }),
      await client.patch(`/api/admin/users/${id}`, { isActive: false }),
    ]) {
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe('last_admin');
    }
    // 停用中的 admin 不算「啟用中」：多一個停用的 admin 不影響結果
    const inactive = await h.makeUser({ email: 'inactive-admin@example.com', role: 'admin', isActive: false });
    const still = await client.patch(`/api/admin/users/${id}`, { role: 'user' });
    expect(still.status).toBe(409);
    expect((await client.delete(`/api/admin/users/${inactive.id}`)).status).toBe(204);
  });

  it('還有另一個啟用中的 admin 時可以降級、停用、刪除', async () => {
    const { client } = await loggedInAdmin();
    const b = await h.makeUser({ email: 'b@example.com', role: 'admin' });
    expect((await client.patch(`/api/admin/users/${b.id}`, { role: 'user' })).status).toBe(200);
    expect((await client.patch(`/api/admin/users/${b.id}`, { role: 'admin' })).status).toBe(200);
    expect((await client.patch(`/api/admin/users/${b.id}`, { isActive: false })).status).toBe(200);
    expect((await client.delete(`/api/admin/users/${b.id}`)).status).toBe(204);
  });

  it('兩個管理員同時互相降級／停用，只有一個會成功（交易內鎖定）', async () => {
    const a = await h.makeUser({ email: 'a@example.com', role: 'admin' });
    const b = await h.makeUser({ email: 'b@example.com', role: 'admin' });
    const ca = h.client();
    const cb = h.client();
    await ca.login(a.email);
    await cb.login(b.email);
    for (let round = 0; round < 3; round++) {
      await h.pool.query(`UPDATE users SET role = 'admin', is_active = true`);
      const [r1, r2] = await Promise.all([
        ca.patch(`/api/admin/users/${b.id}`, { role: 'user' }),
        cb.patch(`/api/admin/users/${a.id}`, { isActive: false }),
      ]);
      // 輸的那個要嘛在資料庫交易內被擋（409），要嘛在驗證階段就因對方先提交而失去權限（401／403）；
      // 兩者都成功就代表鎖失效。
      const statuses = [r1.status, r2.status];
      expect(statuses.filter((s) => s === 200)).toHaveLength(1);
      expect(statuses.filter((s) => [401, 403, 409].includes(s))).toHaveLength(1);
      const left = await h.pool.query(`SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND is_active`);
      expect(left.rows[0].n).toBe(1);
    }
  });
});

describe('刪除', () => {
  it('刪除使用者，連帶刪除 session 與畫布', async () => {
    const { client } = await loggedInAdmin();
    const target = await h.makeUser({ email: 'target@example.com' });
    await h.pool.query(`INSERT INTO canvases (user_id, state) VALUES ($1, '{}')`, [target.id]);
    const victim = h.client();
    await victim.login(target.email);
    const res = await client.delete(`/api/admin/users/${target.id}`);
    expect(res.status).toBe(204);
    expect((await h.pool.query('SELECT 1 FROM users WHERE id = $1', [target.id])).rowCount).toBe(0);
    expect((await h.pool.query('SELECT 1 FROM canvases WHERE user_id = $1', [target.id])).rowCount).toBe(0);
    expect(await countSessions(h.pool, target.id)).toBe(0);
    expect((await victim.get('/api/auth/me')).status).toBe(401);
  });

  it('不能刪自己（409 cannot_delete_self）；不存在回 404', async () => {
    const { client, id } = await loggedInAdmin();
    await h.makeUser({ email: 'b@example.com', role: 'admin' });
    const self = await client.delete(`/api/admin/users/${id}`);
    expect(self.status).toBe(409);
    expect(await errorCode(self)).toBe('cannot_delete_self');
    const missing = await client.delete('/api/admin/users/00000000-0000-4000-8000-000000000000');
    expect(missing.status).toBe(404);
  });

  it('最後一個啟用中的 admin 不能被刪除（HTTP 上只有競態才碰得到，直接測交易邏輯）', async () => {
    const only = await h.makeUser({ email: 'only@example.com', role: 'admin' });
    await h.makeUser({ email: 'normal@example.com', role: 'user' });
    await expect(deleteUser(h.pool, only.id, '00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ code: 'last_admin' });
    expect((await h.pool.query('SELECT 1 FROM users WHERE id = $1', [only.id])).rowCount).toBe(1);
  });
});
