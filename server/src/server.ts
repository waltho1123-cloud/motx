import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { createPool, runMigrations } from './db.ts';
import { EnvError, loadEnv, type AppEnv } from './env.ts';
import { ensureBootstrapAdmin } from './users.ts';

/** 啟動失敗的訊息只印原因與錯誤名稱／代碼，不印連線字串、密碼或任何環境變數的值。 */
function describe(err: unknown): string {
  if (err instanceof EnvError) return err.message;
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? `${err.name} (${code})` : err.name;
  }
  return typeof err;
}

async function main(): Promise<void> {
  let env: AppEnv;
  try {
    env = loadEnv();
  } catch (err) {
    console.error(`啟動失敗：${describe(err)}`);
    process.exitCode = 1;
    return;
  }
  if (process.env.HUB_JWT_SECRET !== undefined && env.HUB_JWT_SECRET === '') {
    console.warn('HUB_JWT_SECRET 已設定但不可用（空白，或前後帶空白／換行），Wiwi Hub 登入停用。');
  }

  const pool = createPool(env.DATABASE_URL);
  try {
    await runMigrations(pool);
    const bootstrap = await ensureBootstrapAdmin(pool, env);
    if (bootstrap === 'created') console.log('bootstrap admin created');
  } catch (err) {
    console.error(`啟動失敗（資料庫遷移或 bootstrap）：${describe(err)}`);
    await pool.end().catch(() => undefined);
    process.exitCode = 1;
    return;
  }

  const app = createApp({ env, pool });
  const server = serve({ fetch: app.fetch, port: env.PORT, hostname: '0.0.0.0' }, (info) => {
    console.log(`motx listening on port ${info.port}`);
  });

  const shutdown = (): void => {
    server.close();
    pool
      .end()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err: unknown) => {
  console.error(`啟動失敗：${describe(err)}`);
  process.exitCode = 1;
});
