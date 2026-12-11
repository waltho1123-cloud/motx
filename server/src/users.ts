import { hashPassword, isValidEmail, isValidName, isValidPassword, normalizeEmail } from './auth.ts';
import { withTransaction, type Pool, type Queryable } from './db.ts';
import { EnvError, type AppEnv } from './env.ts';

export type Role = 'admin' | 'user';

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  role: Role;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
  last_login_at: Date | null;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  hasPassword: boolean;
}

export interface AdminUser extends PublicUser {
  isActive: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export function toPublicUser(row: UserRow): PublicUser {
  return { id: row.id, email: row.email, name: row.name, role: row.role, hasPassword: row.password_hash !== null };
}

export function toAdminUser(row: UserRow): AdminUser {
  return {
    ...toPublicUser(row),
    isActive: row.is_active,
    createdAt: row.created_at.toISOString(),
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** 領域錯誤：路由層把 code 對應到 HTTP 狀態。 */
export class UserError extends Error {
  constructor(readonly code: 'email_taken' | 'last_admin' | 'not_found' | 'cannot_delete_self') {
    super(code);
  }
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';
}

export async function getUserByEmail(db: Queryable, email: string): Promise<UserRow | null> {
  const r = await db.query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
  return r.rows[0] ?? null;
}

export async function getUserById(db: Queryable, id: string): Promise<UserRow | null> {
  if (!isUuid(id)) return null;
  const r = await db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
  return r.rows[0] ?? null;
}

export async function listUsers(db: Queryable): Promise<UserRow[]> {
  const r = await db.query<UserRow>('SELECT * FROM users ORDER BY created_at ASC, id ASC');
  return r.rows;
}

export async function touchLastLogin(db: Queryable, userId: string): Promise<void> {
  await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [userId]);
}

export interface NewUser {
  email: string;
  name: string;
  role: Role;
  passwordHash: string | null;
}

export async function createUser(db: Queryable, input: NewUser): Promise<UserRow> {
  try {
    const r = await db.query<UserRow>(
      'INSERT INTO users (email, name, role, password_hash) VALUES ($1, $2, $3, $4) RETURNING *',
      [input.email, input.name, input.role, input.passwordHash],
    );
    return r.rows[0]!;
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError('email_taken');
    throw err;
  }
}

export interface UserPatch {
  email?: string;
  name?: string;
  role?: Role;
  isActive?: boolean;
  /** undefined＝不動；null＝移除密碼；字串＝已雜湊的新密碼。 */
  passwordHash?: string | null;
}

/**
 * 修改使用者。先以固定順序（id）鎖住「所有啟用中的 admin ＋ 目標」，再檢查是否會讓系統沒有啟用中的 admin，
 * 檢查與寫入在同一個交易內，兩個同時進行的請求不會一起通過。
 * 停用、改密碼、移除密碼時刪除對方的 session；keepTokenHash 指定的那一個例外（自己改密碼時保留當下這個），
 * 但停用一律全刪。
 */
export async function updateUser(
  pool: Pool,
  id: string,
  patch: UserPatch,
  keepTokenHash: string | null,
): Promise<UserRow> {
  if (!isUuid(id)) throw new UserError('not_found');
  id = id.toLowerCase();
  try {
    return await withTransaction(pool, async (tx) => {
      await tx.query(
        `SELECT id FROM users WHERE (role = 'admin' AND is_active) OR id = $1 ORDER BY id FOR UPDATE`,
        [id],
      );
      const current = (await tx.query<UserRow>('SELECT * FROM users WHERE id = $1', [id])).rows[0];
      if (!current) throw new UserError('not_found');

      const next = {
        email: patch.email ?? current.email,
        name: patch.name ?? current.name,
        role: patch.role ?? current.role,
        isActive: patch.isActive ?? current.is_active,
      };

      const wasActiveAdmin = current.role === 'admin' && current.is_active;
      const willBeActiveAdmin = next.role === 'admin' && next.isActive;
      if (wasActiveAdmin && !willBeActiveAdmin) {
        const others = await tx.query<{ n: string }>(
          `SELECT count(*) AS n FROM users WHERE role = 'admin' AND is_active AND id <> $1`,
          [id],
        );
        if (Number(others.rows[0]!.n) === 0) throw new UserError('last_admin');
      }

      const passwordChanged = patch.passwordHash !== undefined;
      const updated = await tx.query<UserRow>(
        `UPDATE users SET email = $2, name = $3, role = $4, is_active = $5,
           password_hash = CASE WHEN $6::boolean THEN $7 ELSE password_hash END,
           updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, next.email, next.name, next.role, next.isActive, passwordChanged, patch.passwordHash ?? null],
      );

      const deactivated = current.is_active && !next.isActive;
      if (deactivated) {
        await tx.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      } else if (passwordChanged) {
        await deleteSessionsExcept(tx, id, keepTokenHash);
      }
      return updated.rows[0]!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError('email_taken');
    throw err;
  }
}

export async function deleteUser(pool: Pool, id: string, actingUserId: string): Promise<void> {
  if (!isUuid(id)) throw new UserError('not_found');
  id = id.toLowerCase();
  if (id === actingUserId.toLowerCase()) throw new UserError('cannot_delete_self');
  await withTransaction(pool, async (tx) => {
    await tx.query(`SELECT id FROM users WHERE (role = 'admin' AND is_active) OR id = $1 ORDER BY id FOR UPDATE`, [id]);
    const current = (await tx.query<UserRow>('SELECT * FROM users WHERE id = $1', [id])).rows[0];
    if (!current) throw new UserError('not_found');
    if (current.role === 'admin' && current.is_active) {
      const others = await tx.query<{ n: string }>(
        `SELECT count(*) AS n FROM users WHERE role = 'admin' AND is_active AND id <> $1`,
        [id],
      );
      if (Number(others.rows[0]!.n) === 0) throw new UserError('last_admin');
    }
    await tx.query('DELETE FROM users WHERE id = $1', [id]);
  });
}

/** 自己改密碼：寫入新雜湊並刪除其他 session，保留當下這個。 */
export async function changeOwnPassword(pool: Pool, userId: string, passwordHash: string, keepTokenHash: string): Promise<void> {
  await withTransaction(pool, async (tx) => {
    // 先鎖住使用者那一列，再改密碼、刪 session：進行中的登入（建立 session 時會 FOR SHARE 這一列）要嘛先完成而被這裡刪掉，要嘛等到這裡提交後發現雜湊已變。
    await tx.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    await tx.query('UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1', [userId, passwordHash]);
    await deleteSessionsExcept(tx, userId, keepTokenHash);
  });
}

// ---------------------------------------------------------------------------
// session
// ---------------------------------------------------------------------------

export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/**
 * 有條件地建立 session，回傳是否真的寫入。
 * 在同一個 SQL 內鎖住（FOR SHARE）使用者那一列，並要求使用者仍啟用中、且（密碼登入時）
 * 密碼雜湊仍等於登入時驗過的那一個。密碼變更、移除、停用、刪除都會在交易內先鎖住同一列再刪 session，
 * 所以兩邊互相等待：一旦那些動作提交，用舊憑證進行中的登入就寫不進來（回傳 false）。
 *
 * @param verifiedPasswordHash 密碼登入傳入驗證時用的雜湊；Hub 登入沒有密碼可比，傳 undefined。
 */
export async function createSession(
  db: Queryable,
  userId: string,
  tokenHash: string,
  verifiedPasswordHash?: string,
): Promise<boolean> {
  const r = await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     SELECT $1, u.id, now() + make_interval(secs => $3)
     FROM users u
     WHERE u.id = $2 AND u.is_active AND ($4::text IS NULL OR u.password_hash = $4::text)
     FOR SHARE OF u`,
    [tokenHash, userId, SESSION_MAX_AGE_SECONDS, verifiedPasswordHash ?? null],
  );
  if (!r.rowCount) return false;
  // 順手清掉已過期的 session，避免資料表只增不減。
  await db.query('DELETE FROM sessions WHERE expires_at <= now()');
  return true;
}

/** 資料列存在、未過期、使用者啟用中才回傳使用者；每個請求都重查。 */
export async function findSessionUser(db: Queryable, tokenHash: string): Promise<UserRow | null> {
  const r = await db.query<UserRow>(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.is_active`,
    [tokenHash],
  );
  return r.rows[0] ?? null;
}

export async function deleteSession(db: Queryable, tokenHash: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
}

async function deleteSessionsExcept(db: Queryable, userId: string, keepTokenHash: string | null): Promise<void> {
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND ($2::text IS NULL OR token_hash <> $2)', [userId, keepTokenHash]);
}

// ---------------------------------------------------------------------------
// bootstrap
// ---------------------------------------------------------------------------

/**
 * 啟動時若 BOOTSTRAP_ADMIN_EMAIL 還沒有帳號，就建立一個啟用中的 admin。帳號已存在則完全不動
 * （已停用或不是 admin 也一樣），而且不檢查 BOOTSTRAP_ADMIN_PASSWORD／BOOTSTRAP_ADMIN_NAME。
 * 需要建立帳號而設定不合規定時丟 EnvError（訊息只講變數名，不含值，啟動時會印出原因），讓啟動失敗。
 */
export async function ensureBootstrapAdmin(pool: Pool, env: AppEnv): Promise<'created' | 'exists' | 'skipped'> {
  if (env.BOOTSTRAP_ADMIN_EMAIL === null) return 'skipped';
  const email = normalizeEmail(env.BOOTSTRAP_ADMIN_EMAIL);
  if (!isValidEmail(email)) throw new EnvError('BOOTSTRAP_ADMIN_EMAIL 不是合法的 Email');

  // 帳號已存在時這組變數完全沒有作用，所以先查帳號、再檢查姓名與密碼。
  // 順序反過來的話，「建好帳號後把 BOOTSTRAP_ADMIN_PASSWORD 從環境變數移除」
  // 這個合理的收尾動作會讓下一次啟動失敗。
  if (await getUserByEmail(pool, email)) return 'exists';

  if (!isValidName(env.BOOTSTRAP_ADMIN_NAME)) throw new EnvError('BOOTSTRAP_ADMIN_NAME 不符合姓名規則');
  const password = env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!isValidPassword(password, email)) throw new EnvError('BOOTSTRAP_ADMIN_PASSWORD 缺少或不符合密碼規則（8 到 128 個字元，且不得與 Email 相同）');

  const passwordHash = await hashPassword(password);
  const r = await pool.query(
    `INSERT INTO users (email, name, role, password_hash) VALUES ($1, $2, 'admin', $3) ON CONFLICT (email) DO NOTHING`,
    [email, env.BOOTSTRAP_ADMIN_NAME, passwordHash],
  );
  return r.rowCount ? 'created' : 'exists';
}

// ---------------------------------------------------------------------------
// canvas
// ---------------------------------------------------------------------------

export async function getCanvas(db: Queryable, userId: string): Promise<{ state: unknown; updatedAt: Date } | null> {
  const r = await db.query<{ state: unknown; updated_at: Date }>('SELECT state, updated_at FROM canvases WHERE user_id = $1', [userId]);
  const row = r.rows[0];
  return row ? { state: row.state, updatedAt: row.updated_at } : null;
}

export async function saveCanvas(db: Queryable, userId: string, state: unknown): Promise<Date> {
  const r = await db.query<{ updated_at: Date }>(
    `INSERT INTO canvases (user_id, state) VALUES ($1, $2::jsonb)
     ON CONFLICT (user_id) DO UPDATE SET state = EXCLUDED.state, updated_at = now()
     RETURNING updated_at`,
    [userId, JSON.stringify(state)],
  );
  return r.rows[0]!.updated_at;
}
