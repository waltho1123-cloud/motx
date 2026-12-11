import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { HUB_AUDIENCE, decodeBase64urlStrict, isUsableHubSecret, verifyHubSsoToken } from '../../src/hub-sso.ts';
import { TEST_HUB_SECRET, b64url, signToken, validClaims } from '../sign-token.ts';

const NOW = 1_800_000_000;

function verify(token: unknown, secret: unknown = TEST_HUB_SECRET) {
  return verifyHubSsoToken(token, secret, NOW);
}

describe('verifyHubSsoToken', () => {
  it('audience 是 motx-app', () => {
    expect(HUB_AUDIENCE).toBe('motx-app');
  });

  it('合法票證通過，email 正規化為 trim＋小寫', () => {
    const token = signToken(validClaims(NOW, { email: '  Someone@Example.COM ' }));
    expect(verify(token)).toEqual({ ok: true, email: 'someone@example.com' });
  });

  it('壞簽章被拒', () => {
    const token = signToken(validClaims(NOW), 'another-fake-secret');
    expect(verify(token)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('密鑰不可用（空、前後有空白）一律拒', () => {
    const token = signToken(validClaims(NOW));
    expect(verify(token, '')).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verify(token, `${TEST_HUB_SECRET}\n`)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyHubSsoToken(token, undefined, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(isUsableHubSecret(' x')).toBe(false);
    expect(isUsableHubSecret('x')).toBe(true);
  });

  it('alg 不是 HS256 被拒（none、HS512）', () => {
    expect(verify(signToken(validClaims(NOW), TEST_HUB_SECRET, { alg: 'none', typ: 'JWT' }))).toEqual({ ok: false, reason: 'bad_alg' });
    expect(verify(signToken(validClaims(NOW), TEST_HUB_SECRET, { alg: 'HS512', typ: 'JWT' }))).toEqual({ ok: false, reason: 'bad_alg' });
  });

  it('aud 不符被拒（含陣列形式）', () => {
    expect(verify(signToken(validClaims(NOW, { aud: 'wiwi-inout-scan' })))).toEqual({ ok: false, reason: 'bad_audience' });
    expect(verify(signToken(validClaims(NOW, { aud: ['motx-app'] })))).toEqual({ ok: false, reason: 'bad_audience' });
  });

  it('iss 不符被拒', () => {
    expect(verify(signToken(validClaims(NOW, { iss: 'someone-else' })))).toEqual({ ok: false, reason: 'bad_issuer' });
  });

  it('過期被拒，30 秒內的時鐘誤差可容忍', () => {
    expect(verify(signToken(validClaims(NOW - 200, { exp: NOW - 31 })))).toEqual({ ok: false, reason: 'expired' });
    expect(verify(signToken(validClaims(NOW - 200, { exp: NOW - 29 })))).toMatchObject({ ok: true });
  });

  it('iat 在未來太遠被拒', () => {
    expect(verify(signToken(validClaims(NOW + 100, { exp: NOW + 160 })))).toEqual({ ok: false, reason: 'not_yet_valid' });
  });

  it('壽命超過 600 秒被拒，剛好 600 秒通過', () => {
    expect(verify(signToken(validClaims(NOW, { exp: NOW + 601 })))).toEqual({ ok: false, reason: 'bad_exp_iat' });
    expect(verify(signToken(validClaims(NOW, { exp: NOW + 600 })))).toMatchObject({ ok: true });
  });

  it('缺 exp 或 iat 被拒', () => {
    const claims = validClaims(NOW);
    delete claims.exp;
    expect(verify(signToken(claims))).toEqual({ ok: false, reason: 'bad_exp_iat' });
  });

  it('email 形狀不對被拒', () => {
    for (const email of ['no-at-sign', 'a@b@c', '@example.com', 'a@', 123, null]) {
      expect(verify(signToken(validClaims(NOW, { email })))).toEqual({ ok: false, reason: 'bad_email' });
    }
  });

  it('非嚴格 base64url 被拒：padding、標準 base64 字元、空白、非 canonical 末字元', () => {
    const good = signToken(validClaims(NOW));
    const [h, p, s] = good.split('.') as [string, string, string];
    expect(verify(`${h}.${p}.${s}=`)).toEqual({ ok: false, reason: 'malformed' });
    expect(verify(`${h}.${p}.${s.slice(0, 10)}+${s.slice(11)}`)).toEqual({ ok: false, reason: 'malformed' });
    expect(verify(`${h}.${p} .${s}`)).toEqual({ ok: false, reason: 'malformed' });
    // 32 bytes 簽章的第 43 個字元只有高 4 bit 有意義：換成同組 bytes 的另一種寫法必須被拒。
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = s[42]!;
    const alt = alphabet[(alphabet.indexOf(last) + 1) % 64]!;
    const altSig = s.slice(0, 42) + alt;
    expect(Buffer.from(altSig, 'base64url').equals(Buffer.from(s, 'base64url'))).toBe(true);
    expect(verify(`${h}.${p}.${altSig}`)).toEqual({ ok: false, reason: 'malformed' });
    expect(decodeBase64urlStrict('abc=')).toBeNull();
    expect(decodeBase64urlStrict('a')).toBeNull();
  });

  it('結構不對或型別不對被拒', () => {
    expect(verify('a.b')).toEqual({ ok: false, reason: 'malformed' });
    expect(verify('')).toEqual({ ok: false, reason: 'malformed' });
    expect(verify(undefined)).toEqual({ ok: false, reason: 'malformed' });
    expect(verify(['x'])).toEqual({ ok: false, reason: 'malformed' });
    expect(verify('a'.repeat(9000))).toEqual({ ok: false, reason: 'malformed' });
  });

  it('payload 不是物件被拒', () => {
    const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = b64url(JSON.stringify([1, 2]));
    const sig = createHmac('sha256', TEST_HUB_SECRET).update(`${head}.${payload}`).digest('base64url');
    expect(verify(`${head}.${payload}.${sig}`)).toEqual({ ok: false, reason: 'malformed' });
  });
});
