import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { putCanvas } from '../api/endpoints';
import type { AppState } from '../types';
import { createSaveScheduler, type SaveScheduler, type SaveStatus } from './saveScheduler';

export interface AutoSave {
  status: SaveStatus;
  /** 儲存失敗時的說明文字（status 不是 error 時為 null）。 */
  errorMessage: string | null;
  retry: () => void;
  /** 送出尚未存的變動並等到結束，回傳是否全部存好。 */
  flush: () => Promise<boolean>;
}

const GENERIC_ERROR = '儲存失敗，請稍後再試。';

/** 伺服器明確拒絕內容（400／413）時，重試不會成功，需要使用者先改內容。 */
function isRejection(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 400 || error.status === 413);
}

function describeError(error: unknown): string {
  if (isRejection(error)) return `${error.message} 請縮短過長的欄位後再試。`;
  return GENERIC_ERROR;
}

export function useAutoSave(state: AppState): AutoSave {
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const statusRef = useRef<SaveStatus>('saved');
  const lastErrorRef = useRef<unknown>(null);
  const schedulerRef = useRef<SaveScheduler<AppState> | null>(null);
  const lastStateRef = useRef(state);

  useEffect(() => {
    const scheduler = createSaveScheduler<AppState>({
      send: async (value) => {
        await putCanvas(value);
      },
      sendKeepalive: async (value) => {
        await putCanvas(value, { keepalive: true });
      },
      onStatus: (next, error) => {
        statusRef.current = next;
        lastErrorRef.current = next === 'error' ? error : null;
        setStatus(next);
        setErrorMessage(next === 'error' ? describeError(error) : null);
      },
    });
    schedulerRef.current = scheduler;

    // 失敗而未存的變動：回到前景或網路恢復時自動重試（被伺服器拒絕的內容重試也不會成功，略過）。
    const retryIfRecoverable = () => {
      if (statusRef.current === 'error' && !isRejection(lastErrorRef.current)) {
        scheduler.retryIfFailed();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') scheduler.hide();
      else retryIfRecoverable();
    };
    const onPageHide = () => scheduler.close();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('online', retryIfRecoverable);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('online', retryIfRecoverable);
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (state === lastStateRef.current) return;
    lastStateRef.current = state;
    schedulerRef.current?.notify(state);
  }, [state]);

  const retry = useCallback(() => schedulerRef.current?.retry(), []);
  const flush = useCallback(async () => {
    await schedulerRef.current?.flush();
    return statusRef.current !== 'error';
  }, []);

  return { status, errorMessage, retry, flush };
}
