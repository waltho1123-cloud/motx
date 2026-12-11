import { describe, expect, it } from 'vitest';
import { resolveInsideRoot } from '../../src/static.ts';

describe('resolveInsideRoot（直接呼叫，不經 URL 正規化）', () => {
  const root = '/srv/dist';

  it('一般路徑對應到根目錄底下', () => {
    expect(resolveInsideRoot(root, '/')).toBe('/srv/dist');
    expect(resolveInsideRoot(root, '/index.html')).toBe('/srv/dist/index.html');
    expect(resolveInsideRoot(root, '/assets/app.js')).toBe('/srv/dist/assets/app.js');
    expect(resolveInsideRoot(root, '/a%20b.txt')).toBe('/srv/dist/a b.txt');
    expect(resolveInsideRoot(root, 'no-leading-slash.js')).toBe('/srv/dist/no-leading-slash.js');
  });

  it('路徑穿越、編碼的穿越、反斜線、NUL、壞編碼一律回 null', () => {
    const bad = [
      '/..',
      '/../secret.txt',
      '/assets/../../secret.txt',
      '/%2e%2e/secret.txt',
      '/%2E%2E/secret.txt',
      '/assets/..%2fsecret.txt',
      '/assets/..%2F..%2Fsecret.txt',
      '..%2fsecret.txt',
      '/..\\secret.txt',
      '/a%5cb',
      '/a\\b',
      '/%00',
      '/index.html%00.png',
      '/\u0000',
      '/%E0%A4%A',
      '/%',
      '/%zz',
    ];
    for (const path of bad) expect(resolveInsideRoot(root, path), path).toBeNull();
  });
});
