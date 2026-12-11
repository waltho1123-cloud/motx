import { describe, expect, it } from 'vitest';
import {
  BusyError,
  LoginLimiter,
  ScryptGate,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  isValidEmail,
  isValidName,
  isValidPassword,
  normalizeEmail,
  verifyPasswordHash,
} from '../../src/auth.ts';

describe('密碼雜湊', () => {
  it('格式為 scrypt$N$r$p$salt$hash，同一密碼每次 salt 不同，能正確比對', async () => {
    const a = await hashPassword('fake-password-1');
    const b = await hashPassword('fake-password-1');
    expect(a).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(a).not.toBe(b);
    expect(await verifyPasswordHash('fake-password-1', a)).toBe(true);
    expect(await verifyPasswordHash('fake-password-2', a)).toBe(false);
  });

  it('損毀的儲存格式回 false 而不丟例外', async () => {
    for (const stored of ['', 'x', 'scrypt$a$b$c$d$e', 'scrypt$16384$8$1$salt$zz', 'bcrypt$1$2$3$4$5', 'scrypt$16384$8$1$$aa']) {
      expect(await verifyPasswordHash('whatever', stored)).toBe(false);
    }
  });
});

describe('session token', () => {
  it('32 個位元組的 base64url，雜湊為 64 字元 hex', () => {
    const token = generateSessionToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateSessionToken()).not.toBe(token);
    expect(hashSessionToken(token)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('email 規則', () => {
  it('正規化為 trim＋小寫', () => {
    expect(normalizeEmail('  A@B.COM ')).toBe('a@b.com');
  });
  it('合法的通過', () => {
    expect(isValidEmail('a@b')).toBe(true);
    expect(isValidEmail('someone+tag@example.co.uk')).toBe(true);
  });
  it('不合法的拒絕', () => {
    expect(isValidEmail('a@')).toBe(false);
    expect(isValidEmail('@b')).toBe(false);
    expect(isValidEmail('ab')).toBe(false);
    expect(isValidEmail('a@@b')).toBe(false);
    expect(isValidEmail('a@b@c')).toBe(false);
    expect(isValidEmail('a b@c')).toBe(false);
    expect(isValidEmail('a\u0007@c')).toBe(false);
    expect(isValidEmail('a​@c')).toBe(false); // 格式字元 Cf
    expect(isValidEmail('a\ud800@c')).toBe(false); // 孤立代理對
    expect(isValidEmail(`${'a'.repeat(251)}@b.c`)).toBe(false); // 255，超過 254
    expect(isValidEmail(`${'a'.repeat(250)}@b.c`)).toBe(true); // 剛好 254
  });
});

describe('姓名規則', () => {
  it('1 到 100 個字元、無控制字元', () => {
    expect(isValidName('王小明')).toBe(true);
    expect(isValidName('a'.repeat(100))).toBe(true);
    expect(isValidName('a'.repeat(101))).toBe(false);
    expect(isValidName('')).toBe(false);
    expect(isValidName('a\nb')).toBe(false);
    expect(isValidName('a\u0000b')).toBe(false);
  });
});

describe('密碼規則', () => {
  it('8 到 128 個字元，且不得等於 email', () => {
    expect(isValidPassword('12345678', 'a@b.c')).toBe(true);
    expect(isValidPassword('x'.repeat(128), 'a@b.c')).toBe(true);
    expect(isValidPassword('x'.repeat(129), 'a@b.c')).toBe(false);
    expect(isValidPassword('1234567', 'a@b.c')).toBe(false);
    expect(isValidPassword('Admin@Example.com', 'admin@example.com')).toBe(false);
    expect(isValidPassword(12345678, 'a@b.c')).toBe(false);
    expect(isValidPassword(null, 'a@b.c')).toBe(false);
  });
});

describe('登入限流', () => {
  const T0 = 1_000_000;
  const WINDOW = 15 * 60 * 1000;

  it('同一 key 失敗 5 次後，第 6 次被擋', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < 5; i++) {
      expect(limiter.isLocked('a@b.c', T0 + i)).toBe(false);
      limiter.recordFailure('a@b.c', T0 + i);
    }
    expect(limiter.isLocked('a@b.c', T0 + 6)).toBe(true);
    expect(limiter.isLocked('other@b.c', T0 + 6)).toBe(false);
  });

  it('時間過了自動恢復', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < 5; i++) limiter.recordFailure('a@b.c', T0);
    expect(limiter.isLocked('a@b.c', T0 + WINDOW - 1)).toBe(true);
    expect(limiter.isLocked('a@b.c', T0 + WINDOW)).toBe(false);
    limiter.recordFailure('a@b.c', T0 + WINDOW);
    expect(limiter.isLocked('a@b.c', T0 + WINDOW + 1)).toBe(false);
  });

  it('成功歸零', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < 4; i++) limiter.recordFailure('a@b.c', T0);
    limiter.recordSuccess('a@b.c');
    limiter.recordFailure('a@b.c', T0);
    expect(limiter.isLocked('a@b.c', T0)).toBe(false);
  });

  function lock(limiter: LoginLimiter, key: string, now: number): void {
    for (let i = 0; i < 5; i++) limiter.recordFailure(key, now);
  }

  it('容量滿時先回收已過期的紀錄', () => {
    const limiter = new LoginLimiter(5, WINDOW, 3);
    lock(limiter, 'k1', T0);
    lock(limiter, 'k2', T0);
    limiter.recordFailure('k3', T0 + WINDOW - 1);
    // k1、k2 此時已過期：新 key 進來時被回收，不會誤淘汰 k3
    limiter.recordFailure('k4', T0 + WINDOW);
    expect(limiter.size).toBe(2);
    expect(limiter.isLocked('k1', T0 + WINDOW)).toBe(false);
    limiter.recordFailure('k3', T0 + WINDOW);
    limiter.recordFailure('k3', T0 + WINDOW);
    limiter.recordFailure('k3', T0 + WINDOW);
    limiter.recordFailure('k3', T0 + WINDOW);
    expect(limiter.isLocked('k3', T0 + WINDOW)).toBe(true);
  });

  it('仍然滿時只淘汰「未鎖定」的最舊紀錄，鎖定的保留', () => {
    const limiter = new LoginLimiter(5, WINDOW, 3);
    lock(limiter, 'locked', T0); // 最舊，但已鎖定
    limiter.recordFailure('u1', T0 + 1);
    limiter.recordFailure('u2', T0 + 2);
    limiter.recordFailure('u3', T0 + 3); // 淘汰 u1，不是 locked
    expect(limiter.size).toBe(3);
    expect(limiter.isLocked('locked', T0 + 4)).toBe(true);
    // u1 被淘汰：重新累積 4 次不會鎖；u2 還在
    for (let i = 0; i < 4; i++) limiter.recordFailure('u1', T0 + 5);
    expect(limiter.isLocked('u1', T0 + 6)).toBe(false);
    expect(limiter.size).toBe(3);
  });

  it('全部都是未過期的鎖定紀錄時不新增，表外的 key 一律視為鎖定（fail closed），直到有紀錄過期', () => {
    const limiter = new LoginLimiter(5, WINDOW, 3);
    lock(limiter, 'a', T0);
    lock(limiter, 'b', T0 + 1);
    lock(limiter, 'c', T0 + 2);
    expect(limiter.isLocked('stranger', T0 + 3)).toBe(true);
    limiter.recordFailure('stranger', T0 + 3);
    expect(limiter.size).toBe(3);
    expect(limiter.isLocked('a', T0 + WINDOW - 1)).toBe(true);
    expect(limiter.isLocked('stranger', T0 + WINDOW - 1)).toBe(true);
    // a 在 T0 + WINDOW 過期後有空位：表外的 key 不再被視為鎖定，而且可以被記錄
    expect(limiter.isLocked('stranger', T0 + WINDOW)).toBe(false);
    limiter.recordFailure('stranger', T0 + WINDOW);
    expect(limiter.size).toBe(3);
    expect(limiter.isLocked('b', T0 + WINDOW)).toBe(true);
  });

  it('灌入 maxEntries+50 個不同 key 後，原本鎖定的仍然鎖定，size 不超過上限', () => {
    const max = 100;
    const limiter = new LoginLimiter(5, WINDOW, max);
    lock(limiter, 'victim@x.y', T0);
    for (let i = 0; i < max + 50; i++) {
      limiter.recordFailure(`flood${i}@x.y`, T0 + 1 + i);
      expect(limiter.size).toBeLessThanOrEqual(max);
    }
    expect(limiter.isLocked('victim@x.y', T0 + 1000)).toBe(true);
    expect(limiter.isLocked('victim@x.y', T0 + WINDOW - 1)).toBe(true);
    expect(limiter.isLocked('victim@x.y', T0 + WINDOW)).toBe(false);
  });

  it('灌入的 key 全部都鎖定（每個失敗 5 次）也守得住：已鎖定的不被擠掉，size 不超過上限', () => {
    const max = 20;
    const limiter = new LoginLimiter(5, WINDOW, max);
    lock(limiter, 'victim@x.y', T0);
    for (let i = 0; i < max + 50; i++) {
      lock(limiter, `flood${i}@x.y`, T0 + 1 + i);
      expect(limiter.size).toBeLessThanOrEqual(max);
    }
    expect(limiter.isLocked('victim@x.y', T0 + 1000)).toBe(true);
  });
});

describe('scrypt 閘門', () => {
  function deferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  it('同時最多 N 個在算，排隊上限滿了立刻丟 BusyError，之後恢復', async () => {
    const gate = new ScryptGate(2, 3);
    const gates = Array.from({ length: 5 }, deferred);
    let running = 0;
    let maxRunning = 0;
    const tasks = gates.map((g) =>
      gate.run(async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        await g.promise;
        running -= 1;
      }),
    );
    await Promise.resolve();
    expect(gate.active).toBe(2);
    expect(gate.queued).toBe(3);
    await expect(gate.run(async () => undefined)).rejects.toBeInstanceOf(BusyError);

    for (const g of gates) g.resolve();
    await Promise.all(tasks);
    expect(maxRunning).toBe(2);
    expect(gate.active).toBe(0);
    expect(gate.queued).toBe(0);
    await expect(gate.run(async () => 'ok')).resolves.toBe('ok');
  });

  it('任務丟例外也會放出名額', async () => {
    const gate = new ScryptGate(1, 1);
    await expect(gate.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(gate.active).toBe(0);
    await expect(gate.run(async () => 1)).resolves.toBe(1);
  });

  it('hashPassword 與 verifyPasswordHash 都經過閘門：大量併發時多出的會丟 BusyError', async () => {
    const stored = await hashPassword('fake-password-1');
    const results = await Promise.allSettled(Array.from({ length: 60 }, () => verifyPasswordHash('fake-password-1', stored)));
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected.length).toBeGreaterThan(0);
    for (const r of rejected) expect((r as PromiseRejectedResult).reason).toBeInstanceOf(BusyError);
    const hashed = await Promise.allSettled(Array.from({ length: 60 }, () => hashPassword('fake-password-1')));
    expect(hashed.some((r) => r.status === 'rejected')).toBe(true);
    // 恢復後正常
    expect(await verifyPasswordHash('fake-password-1', stored)).toBe(true);
  });
});
