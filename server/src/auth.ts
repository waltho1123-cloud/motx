import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

type ScryptFn = (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number },
) => Promise<Buffer>;

const scryptAsync = promisify(scrypt) as unknown as ScryptFn;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

/** 全域 scrypt 閘門：同時最多幾個在算、最多幾個排隊；超過就立刻失敗（路由回 503 busy）。 */
export const SCRYPT_MAX_CONCURRENT = 2;
export const SCRYPT_MAX_QUEUED = 20;

/** scrypt 閘門滿載。路由把它轉成 HTTP 503 `busy`，且不計入登入失敗次數。 */
export class BusyError extends Error {
  constructor() {
    super('busy');
    this.name = 'BusyError';
  }
}

export class ScryptGate {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly maxConcurrent = SCRYPT_MAX_CONCURRENT,
    private readonly maxQueued = SCRYPT_MAX_QUEUED,
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= this.maxConcurrent) {
      if (this.waiting.length >= this.maxQueued) throw new BusyError();
      // 輪到時由 release() 直接把名額交給我們（running 不減不加）。
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running += 1;
    }
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }

  get active(): number {
    return this.running;
  }
  get queued(): number {
    return this.waiting.length;
  }
}

const scryptGate = new ScryptGate();

/** 密碼雜湊，格式 `scrypt$N$r$p$salt(hex)$hash(hex)`，參數寫在字串裡，之後調整成本時舊雜湊仍可驗證。 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = await scryptGate.run(() => scryptAsync(password, salt, SCRYPT_KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }));
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

/** 以 timingSafeEqual 比對；儲存格式損毀一律回 false，不丟例外。 */
export async function verifyPasswordHash(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, nStr, rStr, pStr, salt, hashHex] = parts;
  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);
  if (!Number.isInteger(N) || N <= 1 || !Number.isInteger(r) || r <= 0 || !Number.isInteger(p) || p <= 0) return false;
  if (!salt || !hashHex || !/^[0-9a-f]+$/i.test(hashHex) || hashHex.length % 2 !== 0) return false;
  const expected = Buffer.from(hashHex, 'hex');
  // 閘門滿載的 BusyError 要原樣丟出，不能被當成「密碼不對」。
  return scryptGate.run(async () => {
    try {
      const derived = await scryptAsync(password, salt, expected.length, { N, r, p });
      return derived.length === expected.length && timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  });
}

let dummyHash: Promise<string> | null = null;
/** 帳號不存在、停用或沒有密碼時做一次假比對，讓回應時間接近真的比對。 */
export function getDummyPasswordHash(): Promise<string> {
  if (dummyHash === null) {
    const pending = hashPassword(`timing-padding-${randomBytes(8).toString('hex')}`);
    dummyHash = pending;
    // 閘門滿載而失敗時不能把失敗快取起來，下次重算。
    pending.catch(() => {
      if (dummyHash === pending) dummyHash = null;
    });
  }
  return dummyHash;
}

// ---------------------------------------------------------------------------
// 帳號資料規則
// ---------------------------------------------------------------------------

export const PASSWORD_RULE_MESSAGE = '密碼長度需為 8 到 128 個字元，且不得與 Email 相同。';
export const EMAIL_RULE_MESSAGE = 'Email 格式不正確：長度 3 到 254 個字元，只能有一個 @，且不可含空白或控制字元。';
export const NAME_RULE_MESSAGE = '姓名長度需為 1 到 100 個字元，且不可含控制字元。';

function codePointLength(value: string): number {
  return Array.from(value).length;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

// 空白、控制字元（Cc）、格式字元（Cf）、孤立代理對（Cs）
const FORBIDDEN_EMAIL_CHARS = /[\s\p{Cc}\p{Cf}\p{Cs}]/u;

/** 傳入的必須已經是 normalizeEmail 的結果。 */
export function isValidEmail(email: string): boolean {
  if (email.length < 3 || email.length > 254) return false;
  if (FORBIDDEN_EMAIL_CHARS.test(email)) return false;
  const parts = email.split('@');
  return parts.length === 2 && parts[0] !== '' && parts[1] !== '';
}

export function normalizeName(raw: string): string {
  return raw.trim();
}

export function isValidName(name: string): boolean {
  const length = codePointLength(name);
  return length >= 1 && length <= 100 && !/\p{Cc}/u.test(name);
}

/** email 傳入已正規化的值，用來檢查「密碼不得等於 email」。 */
export function isValidPassword(password: unknown, email: string): password is string {
  if (typeof password !== 'string') return false;
  const length = codePointLength(password);
  if (length < 8 || length > 128) return false;
  return password.trim().toLowerCase() !== email;
}

// ---------------------------------------------------------------------------
// Session token：32 個隨機位元組；cookie 存原值，資料庫只存 SHA-256。
// ---------------------------------------------------------------------------

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// 登入限流：記憶體內、以正規化 email 為鍵、不以 IP 為鍵
// ---------------------------------------------------------------------------

interface FailRecord {
  failCount: number;
  windowStart: number;
}

/**
 * 紀錄容量滿時的規則：先回收已過期的；仍滿就只淘汰「未鎖定」的最舊紀錄；
 * 全部都是未過期的鎖定紀錄時不新增，且不在表內的 key 一律視為鎖定（fail closed），直到有紀錄過期。
 * 因此已鎖定的 key 在整個時間窗內保持鎖定，size 永遠不超過 maxEntries。
 */
export class LoginLimiter {
  // Map 保持插入順序；紀錄只在視窗開始時插入，所以最前面的就是最舊的。
  private readonly records = new Map<string, FailRecord>();

  constructor(
    private readonly maxFails = 5,
    private readonly windowMs = 15 * 60 * 1000,
    private readonly maxEntries = 10_000,
  ) {}

  private current(key: string, now: number): FailRecord | undefined {
    const rec = this.records.get(key);
    if (!rec) return undefined;
    if (now - rec.windowStart >= this.windowMs) {
      this.records.delete(key);
      return undefined;
    }
    return rec;
  }

  private purgeExpired(now: number): void {
    for (const [key, rec] of this.records) {
      if (now - rec.windowStart >= this.windowMs) this.records.delete(key);
    }
  }

  /** 容量滿且全是未過期的鎖定紀錄。 */
  private saturated(now: number): boolean {
    if (this.records.size < this.maxEntries) return false;
    this.purgeExpired(now);
    if (this.records.size < this.maxEntries) return false;
    for (const rec of this.records.values()) {
      if (rec.failCount < this.maxFails) return false;
    }
    return true;
  }

  isLocked(key: string, now: number = Date.now()): boolean {
    const rec = this.current(key, now);
    if (rec) return rec.failCount >= this.maxFails;
    return this.saturated(now);
  }

  recordFailure(key: string, now: number = Date.now()): void {
    const rec = this.current(key, now);
    if (rec) {
      rec.failCount += 1;
      return;
    }
    if (this.records.size >= this.maxEntries) {
      this.purgeExpired(now);
      if (this.records.size >= this.maxEntries) {
        let evict: string | undefined;
        for (const [k, r] of this.records) {
          if (r.failCount < this.maxFails) {
            evict = k;
            break;
          }
        }
        if (evict === undefined) return; // 全是鎖定紀錄：不新增（isLocked 對表外 key 回 true）
        this.records.delete(evict);
      }
    }
    this.records.set(key, { failCount: 1, windowStart: now });
  }

  recordSuccess(key: string): void {
    this.records.delete(key);
  }

  get size(): number {
    return this.records.size;
  }
}
