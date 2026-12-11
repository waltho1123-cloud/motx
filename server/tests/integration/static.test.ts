import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from './helpers.ts';

let root: string;
let withDist: Harness;
let noDist: Harness;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'motx-static-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>spa</title>');
  writeFileSync(join(root, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(join(root, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(join(root, '..', `${relative(join(root, '..'), root)}-secret.txt`), 'outside');
  // 指向根目錄外面的 symlink（檔案與目錄），以及指向根目錄裡面的 symlink
  mkdirSync(`${root}-outdir`);
  writeFileSync(join(`${root}-outdir`, 'leak.txt'), 'outside-dir-secret');
  symlinkSync(`${root}-secret.txt`, join(root, 'link-out.txt'));
  symlinkSync(`${root}-outdir`, join(root, 'link-dir'));
  symlinkSync(`${root}-secret.txt`, join(root, 'assets', 'link-out.js'));
  symlinkSync(join(root, 'favicon.svg'), join(root, 'link-in.svg'));
  // STATIC_DIR 以 process.cwd() 為基準；用相對路徑指到暫存目錄
  withDist = await createHarness({ STATIC_DIR: relative(process.cwd(), root) });
  noDist = await createHarness({ STATIC_DIR: './no-such-dist-dir' });
});
afterAll(async () => {
  await withDist.close();
  await noDist.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(`${root}-secret.txt`, { force: true });
  rmSync(`${root}-outdir`, { recursive: true, force: true });
});

describe('靜態檔與 SPA fallback', () => {
  it('/assets/* 長效快取 immutable，MIME 正確', async () => {
    const res = await withDist.client().get('/assets/app-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
    expect(res.headers.get('Content-Type')).toMatch(/javascript/);
    expect(await res.text()).toBe('console.log(1)');
  });

  it('index.html no-cache、帶 CSP；根路徑與未知路徑都回 index.html', async () => {
    for (const path of ['/', '/index.html', '/some/client/route']) {
      const res = await withDist.client().get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-cache');
      expect(res.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
      expect(res.headers.get('Content-Type')).toMatch(/text\/html/);
      expect(await res.text()).toContain('<title>spa</title>');
    }
    expect((await withDist.client().get('/favicon.svg')).headers.get('Content-Type')).toBe('image/svg+xml');
  });

  it('不存在的 /assets/* 回 404（不回 HTML）；/api、/sso、/healthz 的未知路徑不落到 SPA', async () => {
    expect((await withDist.client().get('/assets/missing.js')).status).toBe(404);
    expect((await withDist.client().get('/api/unknown')).headers.get('Content-Type')).toMatch(/json/);
    expect((await withDist.client().get('/sso/other')).status).toBe(404);
    expect((await withDist.client().get('/healthz/extra')).status).toBe(404);
  });

  it('路徑穿越被擋', async () => {
    const outside = `${relative(join(root, '..'), root)}-secret.txt`;
    for (const path of [`/../${outside}`, `/%2e%2e/${outside}`, `/assets/..%2f..%2f${outside}`, '/%00', '/%E0%A4%A', '/..%5c..%5cetc']) {
      const res = await withDist.client().get(path);
      const text = await res.text();
      expect(text, path).not.toContain('outside');
      expect(res.status === 404 || (res.status === 200 && text.includes('<title>spa</title>')), path).toBe(true);
    }
  });

  it('dist 裡指向根目錄外面的 symlink 不會被送出（當成找不到）', async () => {
    for (const path of ['/link-out.txt', '/link-dir/leak.txt']) {
      const res = await withDist.client().get(path);
      const text = await res.text();
      expect(text, path).not.toContain('outside');
      expect(res.status, path).toBe(200);
      expect(text, path).toContain('<title>spa</title>'); // 與不存在的路徑一樣走 SPA fallback
    }
    // /assets/* 底下找不到仍是 404，不是 HTML
    const asset = await withDist.client().get('/assets/link-out.js');
    expect(asset.status).toBe(404);
    expect(await asset.text()).not.toContain('outside');
  });

  it('指向根目錄裡面的 symlink 照常送出', async () => {
    const res = await withDist.client().get('/link-in.svg');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/svg+xml');
    expect(await res.text()).toContain('<svg');
  });

  it('百分比編碼的 /api、/sso、/healthz 在有 dist 時也不會落到 SPA', async () => {
    for (const path of ['/%61pi/nope', '/%73so/x', '/%68ealthz/x', '/%61pi']) {
      const res = await withDist.client().get(path);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain('<title>spa</title>');
    }
    expect((await withDist.client().get('/%61pi/nope')).headers.get('Content-Type')).toMatch(/json/);
  });

  it('dist 不存在時這些路徑回 404，API 仍可用', async () => {
    expect((await noDist.client().get('/')).status).toBe(404);
    expect((await noDist.client().get('/assets/x.js')).status).toBe(404);
    expect((await noDist.client().get('/healthz')).status).toBe(200);
    expect((await noDist.client().get('/api/auth/me')).status).toBe(401);
  });
});
