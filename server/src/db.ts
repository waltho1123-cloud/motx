import pg from 'pg';
import { MIGRATIONS, type Migration } from './migrations.ts';

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;
/** 最上層的 Pool，或交易中的 PoolClient；兩者的 query() 介面相容。 */
export type Queryable = pg.Pool | pg.PoolClient;

export function createPool(databaseUrl: string): Pool {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  // 閒置連線出錯（例如資料庫重啟）只能吞掉，否則整個行程會因未處理的 error 事件而結束；
  // 下一次借用連線時會自動重連。
  pool.on('error', (err) => {
    console.error('db idle client error', err.name);
  });
  return pool;
}

/** 在單一交易內執行 fn；fn 丟例外就 ROLLBACK 並把例外原樣丟出。 */
export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// 任意固定的 advisory lock 鍵，只要同一個資料庫內不和別的用途衝突即可。
const MIGRATION_LOCK_KEY = 74_201_001;

/**
 * 在 advisory lock 內依序套用尚未套用的遷移，每筆一個交易。多個實例同時啟動時，
 * 後到的會等前一個做完，再看到「都套用過了」。
 */
export async function runMigrations(pool: Pool, migrations: readonly Migration[] = MIGRATIONS): Promise<void> {
  const lockClient = await pool.connect();
  try {
    await lockClient.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await lockClient.query(
        'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
      );
      for (const migration of migrations) {
        const done = await lockClient.query('SELECT 1 FROM schema_migrations WHERE name = $1', [migration.name]);
        if (done.rowCount) continue;
        await lockClient.query('BEGIN');
        try {
          await lockClient.query(migration.sql);
          await lockClient.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration.name]);
          await lockClient.query('COMMIT');
        } catch (err) {
          await lockClient.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      }
    } finally {
      await lockClient.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => undefined);
    }
  } finally {
    lockClient.release();
  }
}
