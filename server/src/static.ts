import { existsSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export interface StaticResult {
  status: 200;
  body: Buffer;
  contentType: string;
  cacheControl: string;
}

export interface StaticSite {
  /** 找不到（或 dist 不存在）回 null，由呼叫端回 404。 */
  lookup(pathname: string): Promise<StaticResult | null>;
}

/** 把 URL 路徑對應到 root 底下的檔案路徑；含路徑穿越、NUL、反斜線、壞編碼一律回 null。 */
export function resolveInsideRoot(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  if (decoded.split('/').includes('..')) return null;
  const full = resolve(root, '.' + (decoded.startsWith('/') ? decoded : `/${decoded}`));
  if (full !== root && !full.startsWith(root + sep)) return null;
  return full;
}

/** dir 以 process.cwd() 為基準；index.html 不存在時所有查詢都回 null，不讓伺服器啟動失敗。 */
export function createStaticSite(dir: string): StaticSite {
  const root = resolve(process.cwd(), dir);
  const indexPath = resolve(root, 'index.html');
  const available = existsSync(indexPath);

  /**
   * 讀檔前對解析後的真實路徑（realpath）再檢查一次是否仍在根目錄（同樣取 realpath）之內，
   * 擋掉 dist/ 裡指向外面的 symlink。不在、讀不到都回 null（當成找不到）。
   */
  async function read(path: string, cacheControl: string): Promise<StaticResult | null> {
    try {
      const [real, realRoot] = await Promise.all([realpath(path), realpath(root)]);
      if (real !== realRoot && !real.startsWith(realRoot + sep)) return null;
      const body = await readFile(real);
      return { status: 200, body, contentType: CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream', cacheControl };
    } catch {
      return null;
    }
  }

  return {
    async lookup(pathname) {
      if (!available) return null;
      const full = resolveInsideRoot(root, pathname);
      if (full === null) return null;
      // 以解碼、正規化後的實際路徑判斷，不看原始 URL 字串。
      const assetsDir = resolve(root, 'assets');
      const isAsset = full === assetsDir || full.startsWith(assetsDir + sep);

      let isFile = false;
      try {
        isFile = (await stat(full)).isFile();
      } catch {
        isFile = false;
      }
      if (isFile) {
        const hit = await read(full, isAsset ? 'public, max-age=31536000, immutable' : 'no-cache');
        if (hit) return hit;
      }
      // 找不到的 /assets/* 不能回 HTML（會被當成 JS／CSS 載入），直接 404。
      if (isAsset) return null;
      return read(indexPath, 'no-cache');
    },
  };
}
