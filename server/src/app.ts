import { Hono } from 'hono';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import {
  EMAIL_RULE_MESSAGE,
  BusyError,
  LoginLimiter,
  NAME_RULE_MESSAGE,
  PASSWORD_RULE_MESSAGE,
  generateSessionToken,
  getDummyPasswordHash,
  hashPassword,
  hashSessionToken,
  isValidEmail,
  isValidName,
  isValidPassword,
  normalizeEmail,
  normalizeName,
  verifyPasswordHash,
} from './auth.ts';
import { validateCanvasState } from './canvas.ts';
import type { Pool } from './db.ts';
import type { AppEnv } from './env.ts';
import { verifyHubSsoToken } from './hub-sso.ts';
import { createStaticSite } from './static.ts';
import {
  SESSION_MAX_AGE_SECONDS,
  UserError,
  changeOwnPassword,
  createSession,
  createUser,
  deleteSession,
  deleteUser,
  findSessionUser,
  getCanvas,
  getUserByEmail,
  getUserById,
  isUuid,
  listUsers,
  saveCanvas,
  toAdminUser,
  toPublicUser,
  touchLastLogin,
  updateUser,
  type Role,
  type UserPatch,
  type UserRow,
} from './users.ts';

/** 開發用的 cookie 名稱；production 用 HOST_SESSION_COOKIE。 */
export const SESSION_COOKIE = 'motx_session';
/** production 的 cookie 名稱：`__Host-` 前綴要求 Secure、Path=/、不帶 Domain，擋掉同網域其他系統的 cookie tossing。 */
export const HOST_SESSION_COOKIE = '__Host-motx_session';
const BODY_LIMIT_BYTES = 256 * 1024;
/** PUT /api/canvas 的本文上限：合法的最大畫布（每個文字欄位都填滿中文字）約 0.6 MB。 */
const CANVAS_BODY_LIMIT_BYTES = 1024 * 1024;
/** 非 production 另外接受的來源：Vite 開發伺服器，以及直接開本機伺服器自己的 port（npm start）。 */
function devOrigins(port: number): string[] {
  return [5173, port].flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]);
}
const HTML_CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 413 | 415 | 429 | 500 | 503;

const BUSY_MESSAGE = '系統忙碌中，請稍後再試。';

interface Vars {
  body: unknown;
  user: UserRow;
  tokenHash: string;
}

export interface AppDeps {
  env: AppEnv;
  pool: Pool;
  /** 測試可注入；預設每個 app 一份新的。 */
  limiter?: LoginLimiter;
}

class HttpError extends Error {
  constructor(
    readonly status: ErrorStatus,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function fail(c: Context, status: ErrorStatus, code: string, message: string): Response {
  return c.json({ error: { code, message } }, status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readLimitedText(request: Request, max: number): Promise<string> {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > max) throw new HttpError(413, 'payload_too_large', '請求內容太大。');
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, 'payload_too_large', '請求內容太大。');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createApp(deps: AppDeps): Hono<{ Variables: Vars }> {
  const { env, pool } = deps;
  const limiter = deps.limiter ?? new LoginLimiter();
  const site = createStaticSite(env.STATIC_DIR);
  const cookieName = env.isProduction ? HOST_SESSION_COOKIE : SESSION_COOKIE;
  const allowedOrigins = [...(env.APP_ORIGIN ? [env.APP_ORIGIN] : []), ...(env.isProduction ? [] : devOrigins(env.PORT))];

  const app = new Hono<{ Variables: Vars }>();

  // ---- 所有回應的安全標頭 ----
  app.use('*', async (c, next) => {
    await next();
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
    c.res.headers.set('X-Frame-Options', 'DENY');
    if (!c.res.headers.has('Referrer-Policy')) c.res.headers.set('Referrer-Policy', 'same-origin');
    if (c.res.headers.get('Content-Type')?.startsWith('text/html')) c.res.headers.set('Content-Security-Policy', HTML_CSP);
  });

  // ---- /api/*：no-store、CSRF、本文解析 ----
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD') {
      if (c.req.header('X-Requested-With') !== 'XMLHttpRequest') return fail(c, 403, 'csrf', '缺少必要的請求標頭。');
      const origin = c.req.header('Origin');
      if (origin !== undefined && !allowedOrigins.includes(origin)) return fail(c, 403, 'bad_origin', '請求來源不被允許。');

      const limit = method === 'PUT' && c.req.path === '/api/canvas' ? CANVAS_BODY_LIMIT_BYTES : BODY_LIMIT_BYTES;
      const raw = await readLimitedText(c.req.raw, limit);
      if (raw !== '') {
        const contentType = (c.req.header('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase();
        if (contentType !== 'application/json') return fail(c, 415, 'unsupported_media_type', '請求內容必須是 application/json。');
        try {
          c.set('body', JSON.parse(raw));
        } catch {
          return fail(c, 400, 'bad_request', '請求內容不是合法的 JSON。');
        }
      }
    }
    await next();
  });

  const requireAuth: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
    const token = getCookie(c, cookieName);
    if (token) {
      const tokenHash = hashSessionToken(token);
      const user = await findSessionUser(pool, tokenHash);
      if (user) {
        c.set('user', user);
        c.set('tokenHash', tokenHash);
        await next();
        return;
      }
    }
    return fail(c, 401, 'unauthenticated', '請先登入。');
  };

  const requireAdmin: MiddlewareHandler<{ Variables: Vars }> = async (c, next) => {
    if (c.var.user.role !== 'admin') return fail(c, 403, 'forbidden', '只有管理員可以使用這個功能。');
    await next();
  };

  function bodyRecord(c: Context<{ Variables: Vars }>): Record<string, unknown> {
    const body = c.var.body;
    if (!isRecord(body)) throw new HttpError(400, 'bad_request', '請求內容格式不正確。');
    return body;
  }

  const secureCookie = env.isProduction;
  function startSession(c: Context<{ Variables: Vars }>, token: string): void {
    setCookie(c, cookieName, token, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: SESSION_MAX_AGE_SECONDS,
      secure: secureCookie,
    });
  }
  function clearCookie(c: Context<{ Variables: Vars }>): void {
    deleteCookie(c, cookieName, { path: '/', secure: secureCookie });
  }
  /** 條件式建立 session；使用者在這期間被停用、刪除或換了憑證時回 false，不發 cookie。 */
  async function openSession(c: Context<{ Variables: Vars }>, user: UserRow, verifiedPasswordHash?: string): Promise<boolean> {
    const token = generateSessionToken();
    if (!(await createSession(pool, user.id, hashSessionToken(token), verifiedPasswordHash))) return false;
    await touchLastLogin(pool, user.id);
    startSession(c, token);
    return true;
  }

  /** UUID 大小寫不分：通過格式檢查後一律轉小寫，之後的比較與查詢都用小寫。 */
  function adminTargetId(c: Context<{ Variables: Vars }>): string {
    const raw = c.req.param('id') ?? '';
    return isUuid(raw) ? raw.toLowerCase() : raw;
  }

  // ---- 公開端點 ----
  app.get('/healthz', (c) => c.json({ ok: true }));

  app.get('/api/auth/config', (c) => c.json({ hubLoginUrl: env.HUB_LOGIN_URL }));

  app.post('/api/auth/login', async (c) => {
    const body = bodyRecord(c);
    if (typeof body.email !== 'string' || typeof body.password !== 'string') {
      return fail(c, 400, 'bad_request', '請填寫 Email 與密碼。');
    }
    const email = normalizeEmail(body.email);
    // 不合格的 email 不可能對得到帳號：不查資料庫、不做 scrypt、不計入限流。
    if (!isValidEmail(email)) return fail(c, 401, 'invalid_credentials', 'Email 或密碼不正確。');
    const key = email;
    if (limiter.isLocked(key)) return fail(c, 429, 'too_many_attempts', '嘗試次數過多，請 15 分鐘後再試。');

    const user = await getUserByEmail(pool, email);
    const usable = user !== null && user.is_active && user.password_hash !== null;
    // 密碼最長 128 字元，超過的不可能正確，不必讓 scrypt 處理超長輸入。
    const candidate = body.password.length > 1024 ? '' : body.password;
    const matched = await verifyPasswordHash(candidate, usable ? user.password_hash! : await getDummyPasswordHash());
    if (!usable || !matched) {
      limiter.recordFailure(key);
      return fail(c, 401, 'invalid_credentials', 'Email 或密碼不正確。');
    }
    // 已帶著舊 session 重新登入：先結束舊的，避免舊 session 繼續有效。
    const oldToken = getCookie(c, cookieName);
    if (oldToken) await deleteSession(pool, hashSessionToken(oldToken));
    if (!(await openSession(c, user, user.password_hash!))) {
      // 驗證期間憑證已被變更（改密碼、停用、刪除），舊憑證不得換到 session。
      limiter.recordFailure(key);
      return fail(c, 401, 'invalid_credentials', 'Email 或密碼不正確。');
    }
    limiter.recordSuccess(key);
    return c.json({ user: toPublicUser(user) });
  });

  app.post('/api/auth/logout', async (c) => {
    const token = getCookie(c, cookieName);
    if (token) await deleteSession(pool, hashSessionToken(token));
    clearCookie(c);
    return c.body(null, 204);
  });

  // ---- Hub 登入 ----
  app.get('/sso/callback', async (c) => {
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    if (env.HUB_JWT_SECRET === '') {
      return c.json({ error: { code: 'not_found', message: '找不到這個頁面。' } }, 404);
    }

    const redirectFail = (label: string, location: string): Response => {
      console.warn(`hub-sso ${label}`);
      clearCookie(c);
      return c.redirect(location, 302);
    };

    try {
      // 不論成功或失敗，先結束這個瀏覽器原本的登入。
      const oldToken = getCookie(c, cookieName);
      if (oldToken) await deleteSession(pool, hashSessionToken(oldToken));

      const tokens = c.req.queries('sso_token') ?? [];
      if (tokens.length !== 1) return redirectFail('malformed', '/?sso=invalid');
      const verified = verifyHubSsoToken(tokens[0], env.HUB_JWT_SECRET);
      if (!verified.ok) return redirectFail(verified.reason, '/?sso=invalid');

      const email = normalizeEmail(verified.email);
      const user = isValidEmail(email) ? await getUserByEmail(pool, email) : null;
      if (!user || !user.is_active) return redirectFail('no_account', '/?sso=no_account');

      if (!(await openSession(c, user))) return redirectFail('no_account', '/?sso=no_account');
      console.log('hub-sso ok');
      return c.redirect('/', 302);
    } catch (err) {
      console.error('hub-sso error', err instanceof Error ? err.name : typeof err);
      return redirectFail('error', '/?sso=invalid');
    }
  });

  // ---- 需要登入 ----
  app.get('/api/auth/me', requireAuth, (c) => c.json({ user: toPublicUser(c.var.user) }));

  app.post('/api/auth/change-password', requireAuth, async (c) => {
    const body = bodyRecord(c);
    const { currentPassword, newPassword } = body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      return fail(c, 400, 'bad_request', '請填寫目前密碼與新密碼。');
    }
    const user = c.var.user;
    if (user.password_hash === null) {
      return fail(c, 400, 'no_password', '這個帳號沒有設定密碼（只能經 Wiwi Hub 登入），請聯絡管理員設定。');
    }
    const key = user.email.slice(0, 320);
    if (limiter.isLocked(key)) return fail(c, 429, 'too_many_attempts', '嘗試次數過多，請 15 分鐘後再試。');
    const candidate = currentPassword.length > 1024 ? '' : currentPassword;
    if (!(await verifyPasswordHash(candidate, user.password_hash))) {
      limiter.recordFailure(key);
      return fail(c, 401, 'invalid_credentials', '目前密碼不正確。');
    }
    limiter.recordSuccess(key);
    if (!isValidPassword(newPassword, user.email)) return fail(c, 400, 'invalid_password', PASSWORD_RULE_MESSAGE);
    await changeOwnPassword(pool, user.id, await hashPassword(newPassword), c.var.tokenHash);
    return c.body(null, 204);
  });

  app.get('/api/canvas', requireAuth, async (c) => {
    const canvas = await getCanvas(pool, c.var.user.id);
    return c.json({ state: canvas?.state ?? null, updatedAt: canvas ? canvas.updatedAt.toISOString() : null });
  });

  app.put('/api/canvas', requireAuth, async (c) => {
    const body = bodyRecord(c);
    const result = validateCanvasState(body.state);
    if (!result.ok) return fail(c, 400, 'invalid_state', '畫布內容不符合格式或超過上限。');
    const updatedAt = await saveCanvas(pool, c.var.user.id, result.state);
    return c.json({ updatedAt: updatedAt.toISOString() });
  });

  // ---- 管理端點 ----
  app.get('/api/admin/users', requireAuth, requireAdmin, async (c) => {
    const rows = await listUsers(pool);
    return c.json({ users: rows.map(toAdminUser) });
  });

  app.post('/api/admin/users', requireAuth, requireAdmin, async (c) => {
    const body = bodyRecord(c);
    if (typeof body.email !== 'string') return fail(c, 400, 'invalid_email', EMAIL_RULE_MESSAGE);
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) return fail(c, 400, 'invalid_email', EMAIL_RULE_MESSAGE);
    if (typeof body.name !== 'string' || !isValidName(normalizeName(body.name))) {
      return fail(c, 400, 'invalid_name', NAME_RULE_MESSAGE);
    }
    if (body.role !== 'admin' && body.role !== 'user') return fail(c, 400, 'invalid_role', '角色必須是 admin 或 user。');
    let passwordHash: string | null = null;
    if (body.password !== undefined && body.password !== null) {
      if (!isValidPassword(body.password, email)) return fail(c, 400, 'invalid_password', PASSWORD_RULE_MESSAGE);
      passwordHash = await hashPassword(body.password);
    }
    const row = await createUser(pool, { email, name: normalizeName(body.name), role: body.role, passwordHash });
    return c.json({ user: toAdminUser(row) }, 201);
  });

  app.patch('/api/admin/users/:id', requireAuth, requireAdmin, async (c) => {
    const body = bodyRecord(c);
    const id = adminTargetId(c);
    const existing = await getUserById(pool, id);
    if (!existing) return fail(c, 404, 'not_found', '找不到這位使用者。');

    const patch: UserPatch = {};
    if (body.email !== undefined) {
      const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
      if (!isValidEmail(email)) return fail(c, 400, 'invalid_email', EMAIL_RULE_MESSAGE);
      patch.email = email;
    }
    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? normalizeName(body.name) : '';
      if (!isValidName(name)) return fail(c, 400, 'invalid_name', NAME_RULE_MESSAGE);
      patch.name = name;
    }
    if (body.role !== undefined) {
      if (body.role !== 'admin' && body.role !== 'user') return fail(c, 400, 'invalid_role', '角色必須是 admin 或 user。');
      patch.role = body.role as Role;
    }
    if (body.isActive !== undefined) {
      if (typeof body.isActive !== 'boolean') return fail(c, 400, 'bad_request', 'isActive 必須是 true 或 false。');
      patch.isActive = body.isActive;
    }
    if (body.password !== undefined) {
      if (body.password === null) {
        patch.passwordHash = null;
      } else {
        if (!isValidPassword(body.password, patch.email ?? existing.email)) {
          return fail(c, 400, 'invalid_password', PASSWORD_RULE_MESSAGE);
        }
        patch.passwordHash = await hashPassword(body.password);
      }
    }
    const keep = existing.id === c.var.user.id ? c.var.tokenHash : null;
    const row = await updateUser(pool, id, patch, keep);
    return c.json({ user: toAdminUser(row) });
  });

  app.delete('/api/admin/users/:id', requireAuth, requireAdmin, async (c) => {
    await deleteUser(pool, adminTargetId(c), c.var.user.id);
    return c.body(null, 204);
  });

  // ---- 錯誤與找不到 ----
  app.onError((err, c) => {
    if (err instanceof BusyError) {
      c.header('Retry-After', '5');
      return fail(c, 503, 'busy', BUSY_MESSAGE);
    }
    if (err instanceof HttpError) return fail(c, err.status, err.code, err.message);
    if (err instanceof UserError) {
      switch (err.code) {
        case 'email_taken':
          return fail(c, 409, 'email_taken', '這個 Email 已經有人使用。');
        case 'last_admin':
          return fail(c, 409, 'last_admin', '系統至少要保留一位啟用中的管理員。');
        case 'cannot_delete_self':
          return fail(c, 409, 'cannot_delete_self', '不能刪除自己的帳號。');
        case 'not_found':
          return fail(c, 404, 'not_found', '找不到這位使用者。');
      }
    }
    console.error('unhandled error', err instanceof Error ? err.name : typeof err);
    c.header('Cache-Control', 'no-store');
    return fail(c, 500, 'internal_error', '伺服器發生錯誤，請稍後再試。');
  });

  app.notFound(async (c) => {
    // c.req.path 是 Hono 解碼後的路徑（/%61pi/x 會變成 /api/x），保留字判斷一定要用它。
    const path = c.req.path;
    const method = c.req.method;
    const reserved = path === '/healthz' || path.startsWith('/healthz/') || path === '/sso' || path.startsWith('/sso/') || path === '/api' || path.startsWith('/api/');
    if (path === '/api' || path.startsWith('/api/')) {
      c.header('Cache-Control', 'no-store');
      return fail(c, 404, 'not_found', '找不到這個 API。');
    }
    if (!reserved && (method === 'GET' || method === 'HEAD')) {
      const file = await site.lookup(new URL(c.req.url).pathname);
      if (file) {
        return c.body(new Uint8Array(file.body), 200, { 'Content-Type': file.contentType, 'Cache-Control': file.cacheControl });
      }
    }
    return c.text('Not Found', 404);
  });

  return app;
}
