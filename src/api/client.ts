const NETWORK_MESSAGE = '無法連線到伺服器，請檢查網路後再試一次。';
const BAD_RESPONSE_MESSAGE = '伺服器回應異常，請稍後再試。';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

let unauthenticatedHandler: (() => void) | null = null;

/** 任何端點回 401 `unauthenticated` 時會呼叫這個函式（登入狀態管理註冊用）。 */
export function setUnauthenticatedHandler(handler: (() => void) | null): void {
  unauthenticatedHandler = handler;
}

/**
 * 瀏覽器對 keepalive 請求的本文有約 64KB 的總量上限，超過會直接拒絕（等於靜默失敗）。
 * 超過此門檻（留一些餘裕給標頭）就當一般請求送出，盡力而為。
 */
const KEEPALIVE_MAX_BODY_BYTES = 60_000;

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface RequestOptions {
  body?: unknown;
  keepalive?: boolean;
}

function readError(status: number, data: unknown): ApiError {
  if (typeof data === 'object' && data !== null && 'error' in data) {
    const err = (data as { error: unknown }).error;
    if (typeof err === 'object' && err !== null) {
      const { code, message } = err as { code?: unknown; message?: unknown };
      if (typeof code === 'string' && typeof message === 'string') {
        return new ApiError(status, code, message);
      }
    }
  }
  return new ApiError(status, 'http_error', BAD_RESPONSE_MESSAGE);
}

export async function request<T>(
  method: Method,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['X-Requested-With'] = 'XMLHttpRequest';

  let body: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const keepalive =
    options.keepalive === true &&
    body !== undefined &&
    new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BODY_BYTES;

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body,
      credentials: 'same-origin',
      keepalive,
    });
  } catch {
    throw new ApiError(0, 'network', NETWORK_MESSAGE);
  }

  if (res.status === 204) return undefined as T;

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new ApiError(res.status, 'bad_response', BAD_RESPONSE_MESSAGE);
  }

  if (!res.ok) {
    const error = readError(res.status, data);
    if (res.status === 401 && error.code === 'unauthenticated') {
      unauthenticatedHandler?.();
    }
    throw error;
  }
  return data as T;
}
