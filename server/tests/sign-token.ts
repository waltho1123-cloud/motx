import { createHmac } from 'node:crypto';

/** 測試專用：用假密鑰簽出 Hub 風格的票證。 */
export const TEST_HUB_SECRET = 'test-hub-secret-not-a-real-secret';

export function b64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

export function signToken(
  claims: Record<string, unknown>,
  secret: string = TEST_HUB_SECRET,
  header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' },
): string {
  const head = b64url(JSON.stringify(header));
  const payload = b64url(JSON.stringify(claims));
  const sig = createHmac('sha256', secret).update(`${head}.${payload}`).digest('base64url');
  return `${head}.${payload}.${sig}`;
}

export function validClaims(now: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: 'wiwi-hub',
    aud: 'motx-app',
    sub: 'hub-user-1',
    email: 'someone@example.com',
    name: 'Someone',
    role: 'staff',
    iat: now,
    exp: now + 60,
    ...overrides,
  };
}
