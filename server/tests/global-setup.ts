import pg from 'pg';

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://motx:motx_dev@127.0.0.1:5493/motx';

/**
 * 確認本機 Postgres 可連線並建立 motx_test。連不上就明確失敗（不是跳過）：
 * 先執行 `docker compose up -d postgres`。
 */
export default async function setup(): Promise<void> {
  const client = new pg.Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
  } catch (err) {
    const code = (err as { code?: string }).code ?? (err as Error).name;
    throw new Error(`無法連線到測試用 Postgres（${code}）。請先執行：docker compose up -d postgres`);
  }
  try {
    const exists = await client.query("SELECT 1 FROM pg_database WHERE datname = 'motx_test'");
    if (!exists.rowCount) await client.query('CREATE DATABASE motx_test');
  } finally {
    await client.end();
  }
}
