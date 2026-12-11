import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool, runMigrations, type Pool } from '../../src/db.ts';
import { EnvError, loadEnv } from '../../src/env.ts';
import { MIGRATIONS } from '../../src/migrations.ts';
import { ensureBootstrapAdmin, getUserByEmail } from '../../src/users.ts';
import { verifyPasswordHash } from '../../src/auth.ts';
import { TEST_DATABASE_URL } from './helpers.ts';

let pool: Pool;
beforeAll(async () => {
  pool = createPool(TEST_DATABASE_URL);
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await pool.query('TRUNCATE users CASCADE');
});

function envWith(extra: Record<string, string>) {
  return loadEnv({ DATABASE_URL: TEST_DATABASE_URL, ...extra });
}

describe('BOOTSTRAP_ADMIN_*', () => {
  it('帳號不存在時建立啟用中的 admin（可用該密碼登入的雜湊、name 預設「管理員」）', async () => {
    const env = envWith({ BOOTSTRAP_ADMIN_EMAIL: ' Boot@Example.com ', BOOTSTRAP_ADMIN_PASSWORD: 'boot-pass-fake-1' });
    expect(await ensureBootstrapAdmin(pool, env)).toBe('created');
    const user = (await getUserByEmail(pool, 'boot@example.com'))!;
    expect(user).toMatchObject({ role: 'admin', is_active: true, name: '管理員' });
    expect(await verifyPasswordHash('boot-pass-fake-1', user.password_hash!)).toBe(true);
  });

  it('使用 BOOTSTRAP_ADMIN_NAME', async () => {
    const env = envWith({ BOOTSTRAP_ADMIN_EMAIL: 'boot@example.com', BOOTSTRAP_ADMIN_PASSWORD: 'boot-pass-fake-1', BOOTSTRAP_ADMIN_NAME: '小明' });
    await ensureBootstrapAdmin(pool, env);
    expect((await getUserByEmail(pool, 'boot@example.com'))!.name).toBe('小明');
  });

  it('已存在時完全不動（不改密碼、角色、狀態、姓名）', async () => {
    await pool.query(`INSERT INTO users (email, name, role, password_hash, is_active) VALUES ('boot@example.com', '舊姓名', 'user', 'scrypt$old', false)`);
    const before = await getUserByEmail(pool, 'boot@example.com');
    const env = envWith({ BOOTSTRAP_ADMIN_EMAIL: 'boot@example.com', BOOTSTRAP_ADMIN_PASSWORD: 'boot-pass-fake-1' });
    expect(await ensureBootstrapAdmin(pool, env)).toBe('exists');
    expect(await getUserByEmail(pool, 'boot@example.com')).toEqual(before);
  });

  it('帳號已存在時不檢查密碼與姓名：建好帳號後移除 BOOTSTRAP_ADMIN_PASSWORD 仍可啟動', async () => {
    const first = envWith({ BOOTSTRAP_ADMIN_EMAIL: 'boot@example.com', BOOTSTRAP_ADMIN_PASSWORD: 'boot-pass-fake-1' });
    expect(await ensureBootstrapAdmin(pool, first)).toBe('created');
    const before = await getUserByEmail(pool, 'boot@example.com');

    // 上線後的實際操作：改完密碼就把初始密碼從環境變數移除，只留下 email。
    expect(await ensureBootstrapAdmin(pool, envWith({ BOOTSTRAP_ADMIN_EMAIL: 'boot@example.com' }))).toBe('exists');
    // 留著但已不合規定的值也一樣沒有作用。
    expect(await ensureBootstrapAdmin(pool, envWith({ BOOTSTRAP_ADMIN_EMAIL: ' Boot@Example.com ', BOOTSTRAP_ADMIN_PASSWORD: 'short' }))).toBe('exists');
    expect(
      await ensureBootstrapAdmin(pool, envWith({ BOOTSTRAP_ADMIN_EMAIL: 'boot@example.com', BOOTSTRAP_ADMIN_NAME: 'x'.repeat(101) })),
    ).toBe('exists');

    expect(await getUserByEmail(pool, 'boot@example.com')).toEqual(before);
    expect((await pool.query('SELECT 1 FROM users')).rowCount).toBe(1);
  });

  it('帳號不存在時，缺少 BOOTSTRAP_ADMIN_PASSWORD 仍然啟動失敗，且不建立帳號', async () => {
    const err = await ensureBootstrapAdmin(pool, envWith({ BOOTSTRAP_ADMIN_EMAIL: 'boot@example.com' })).catch((e: Error) => e);
    expect(err).toBeInstanceOf(EnvError);
    expect((err as Error).message).toContain('BOOTSTRAP_ADMIN_PASSWORD');
    expect((await pool.query('SELECT 1 FROM users')).rowCount).toBe(0);
  });

  it('email 不合法時一律啟動失敗，不論帳號是否存在', async () => {
    const err = await ensureBootstrapAdmin(pool, envWith({ BOOTSTRAP_ADMIN_EMAIL: 'not-an-email' })).catch((e: Error) => e);
    expect(err).toBeInstanceOf(EnvError);
    expect((err as Error).message).toContain('BOOTSTRAP_ADMIN_EMAIL');
    expect((err as Error).message).not.toContain('not-an-email');
  });

  it('重複執行不會建立第二個帳號', async () => {
    const env = envWith({ BOOTSTRAP_ADMIN_EMAIL: 'boot@example.com', BOOTSTRAP_ADMIN_PASSWORD: 'boot-pass-fake-1' });
    await ensureBootstrapAdmin(pool, env);
    await ensureBootstrapAdmin(pool, env);
    expect((await pool.query('SELECT 1 FROM users')).rowCount).toBe(1);
  });

  it('沒設 email 就略過；設定不合規定時丟錯且訊息不含值', async () => {
    expect(await ensureBootstrapAdmin(pool, envWith({}))).toBe('skipped');
    const bad = envWith({ BOOTSTRAP_ADMIN_EMAIL: 'boot@example.com', BOOTSTRAP_ADMIN_PASSWORD: 'short' });
    const err = await ensureBootstrapAdmin(pool, bad).catch((e: Error) => e);
    // EnvError：server.ts 會印出這類錯誤的訊息（訊息只講變數名，不含值），啟動失敗時才看得到原因
    expect(err).toBeInstanceOf(EnvError);
    expect((err as Error).message).toContain('BOOTSTRAP_ADMIN_PASSWORD');
    expect((err as Error).message).not.toContain('short');
    expect((await pool.query('SELECT 1 FROM users')).rowCount).toBe(0);
  });
});

describe('環境變數與遷移', () => {
  it('production 缺 APP_ORIGIN 啟動失敗；缺 DATABASE_URL 也失敗；錯誤訊息不含連線字串', () => {
    expect(() => loadEnv({ DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'production' })).toThrow(/APP_ORIGIN/);
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
    try {
      loadEnv({ DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'production' });
    } catch (e) {
      expect((e as Error).message).not.toContain(TEST_DATABASE_URL);
    }
  });

  it('HUB_JWT_SECRET 空白或前後帶空白視同未設', () => {
    expect(envWith({ HUB_JWT_SECRET: 'abc ' }).HUB_JWT_SECRET).toBe('');
    expect(envWith({ HUB_JWT_SECRET: '  ' }).HUB_JWT_SECRET).toBe('');
    expect(envWith({ HUB_JWT_SECRET: 'abc' }).HUB_JWT_SECRET).toBe('abc');
  });

  it('遷移可重複執行，且記錄在 schema_migrations', async () => {
    await runMigrations(pool);
    await runMigrations(pool);
    const r = await pool.query<{ name: string }>('SELECT name FROM schema_migrations ORDER BY name');
    expect(r.rows.map((x) => x.name)).toEqual(MIGRATIONS.map((m) => m.name));
  });

  it('sessions.expires_at 有索引（遷移 002）', async () => {
    const r = await pool.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE tablename = 'sessions' AND indexname = 'sessions_expires_at_idx'`);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0]!.indexdef).toContain('(expires_at)');
  });

  it('同時啟動多個實例時遷移只套用一次', async () => {
    const other = createPool(TEST_DATABASE_URL);
    try {
      await Promise.all([runMigrations(pool), runMigrations(other), runMigrations(pool)]);
    } finally {
      await other.end();
    }
    expect((await pool.query('SELECT 1 FROM schema_migrations')).rowCount).toBe(MIGRATIONS.length);
  });
});
