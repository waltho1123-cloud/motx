import { createApp } from '../../src/app.ts';
import { hashPassword } from '../../src/auth.ts';
import { createPool, runMigrations, type Pool } from '../../src/db.ts';
import { loadEnv, type AppEnv } from '../../src/env.ts';
import { createUser, type Role, type UserRow } from '../../src/users.ts';
import { TEST_HUB_SECRET } from '../sign-token.ts';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://motx:motx_dev@127.0.0.1:5493/motx_test';
export const ORIGIN = 'https://motx.test';
export const PASSWORD = 'fake-test-password-1';

export interface Harness {
  pool: Pool;
  env: AppEnv;
  app: ReturnType<typeof createApp>;
  client: () => Client;
  makeUser: (opts?: { email?: string; name?: string; role?: Role; password?: string | null; isActive?: boolean }) => Promise<UserRow>;
  close: () => Promise<void>;
}

/** 連到測試資料庫、套用遷移並清空資料表；每個測試檔各自建立一個。 */
export async function createHarness(envOverrides: Record<string, string> = {}): Promise<Harness> {
  const pool = createPool(TEST_DATABASE_URL);
  await runMigrations(pool);
  await pool.query('TRUNCATE users CASCADE');
  const env = loadEnv({
    DATABASE_URL: TEST_DATABASE_URL,
    APP_ORIGIN: ORIGIN,
    HUB_JWT_SECRET: TEST_HUB_SECRET,
    STATIC_DIR: './server/tests/does-not-exist',
    ...envOverrides,
  });
  const app = createApp({ env, pool });
  return {
    pool,
    env,
    app,
    client: () => new Client(app),
    makeUser: async (opts = {}) => {
      const email = opts.email ?? `user${Math.random().toString(36).slice(2, 10)}@example.com`;
      const password = opts.password === undefined ? PASSWORD : opts.password;
      const row = await createUser(pool, {
        email,
        name: opts.name ?? 'Test User',
        role: opts.role ?? 'user',
        passwordHash: password === null ? null : await hashPassword(password),
      });
      if (opts.isActive === false) await pool.query('UPDATE users SET is_active = false WHERE id = $1', [row.id]);
      return row;
    },
    close: () => pool.end(),
  };
}

export interface RequestOptions {
  json?: unknown;
  raw?: string;
  headers?: Record<string, string>;
  /** 預設非 GET 請求自動帶 X-Requested-With 與 Origin；設 false 可關掉。 */
  csrf?: boolean;
}

/** 帶 cookie jar 的測試用瀏覽器：直接呼叫 app.request，不開 port。 */
export class Client {
  cookie: string | null = null;

  constructor(private readonly app: ReturnType<typeof createApp>) {}

  get sessionCookie(): string | null {
    return this.cookie;
  }

  async request(method: string, path: string, opts: RequestOptions = {}): Promise<Response> {
    const headers: Record<string, string> = { ...opts.headers };
    if (method !== 'GET' && method !== 'HEAD' && opts.csrf !== false) {
      headers['X-Requested-With'] ??= 'XMLHttpRequest';
      headers.Origin ??= ORIGIN;
    }
    if (opts.json !== undefined) headers['Content-Type'] ??= 'application/json';
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await this.app.request(path, {
      method,
      headers,
      body: opts.raw ?? (opts.json !== undefined ? JSON.stringify(opts.json) : undefined),
    });
    this.absorbCookies(res);
    return res;
  }

  private absorbCookies(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      // 開發用 motx_session，production 用 __Host-motx_session；jar 兩種都收。
      const match = /^((?:__Host-)?motx_session)=([^;]*)/.exec(line);
      if (!match) continue;
      this.cookie = match[2] ? `${match[1]}=${match[2]}` : null;
    }
  }

  get(path: string, opts?: RequestOptions): Promise<Response> {
    return this.request('GET', path, opts);
  }
  post(path: string, json?: unknown, opts: RequestOptions = {}): Promise<Response> {
    return this.request('POST', path, { ...opts, json });
  }
  put(path: string, json?: unknown, opts: RequestOptions = {}): Promise<Response> {
    return this.request('PUT', path, { ...opts, json });
  }
  patch(path: string, json?: unknown, opts: RequestOptions = {}): Promise<Response> {
    return this.request('PATCH', path, { ...opts, json });
  }
  delete(path: string, opts?: RequestOptions): Promise<Response> {
    return this.request('DELETE', path, opts);
  }

  async login(email: string, password: string = PASSWORD): Promise<Response> {
    return this.post('/api/auth/login', { email, password });
  }
}

export async function errorCode(res: Response): Promise<string> {
  const body = (await res.json()) as { error?: { code?: string } };
  return body.error?.code ?? '';
}

/** 這個回應所有 Set-Cookie 裡，名稱為 motx_session 或 __Host-motx_session 的那一行。 */
export function findSessionSetCookie(res: Response): string | undefined {
  return res.headers.getSetCookie().find((l) => /^(?:__Host-)?motx_session=/.test(l));
}

export async function countSessions(pool: Pool, userId: string): Promise<number> {
  const r = await pool.query<{ n: string }>('SELECT count(*) AS n FROM sessions WHERE user_id = $1', [userId]);
  return Number(r.rows[0]!.n);
}
