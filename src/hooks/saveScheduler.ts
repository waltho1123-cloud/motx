export type SaveStatus = 'saved' | 'saving' | 'error';

export interface SaveScheduler<T> {
  /** 有新變動：重新計時，延遲後送出最新值。 */
  notify: (value: T) => void;
  /** 失敗後手動重試（沒有未存變動時什麼都不做）。 */
  retry: () => void;
  /** 只在「上一次儲存失敗且未存」時重試（回到前景、網路恢復時用）；回傳是否有重試。 */
  retryIfFailed: () => boolean;
  /** 立刻送出未存的變動並等到結束；失敗時狀態為 error。 */
  flush: () => Promise<void>;
  /**
   * 頁面隱藏（visibilitychange → hidden）：取消延遲計時；
   * 已有請求在路上就不另外送（它結束後會立刻接著送最新值），否則經同一條序列化路徑用 keepalive 送出。
   */
  hide: () => void;
  /**
   * 頁面關閉（pagehide）：沒有請求在路上 → 同 hide；有請求在路上 → 仍另外用 keepalive 送出最新值。
   * 取捨：頁面要關了，等不了在路上的請求；因此有極小機率伺服器先處理 keepalive、再處理舊請求而讓舊值蓋掉新值，
   * 這是已知且接受的風險（相較於直接丟掉最新變動）。
   */
  close: () => void;
  /** 停止所有計時，之後不再回報狀態。 */
  dispose: () => void;
}

export interface SaveSchedulerOptions<T> {
  send: (value: T) => Promise<void>;
  sendKeepalive: (value: T) => Promise<void>;
  /** 狀態變化；status 為 error 時帶上失敗原因。 */
  onStatus: (status: SaveStatus, error?: unknown) => void;
  delayMs?: number;
}

export function createSaveScheduler<T>(options: SaveSchedulerOptions<T>): SaveScheduler<T> {
  const { send, sendKeepalive, onStatus } = options;
  const delayMs = options.delayMs ?? 1000;

  let latest: T | undefined;
  let dirty = false;
  let failed = false;
  let inflight: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const report = (status: SaveStatus, error?: unknown) => {
    if (!disposed) onStatus(status, error);
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const run = (keepalive = false): Promise<void> => {
    clearTimer();
    if (inflight || !dirty || disposed) return inflight ?? Promise.resolve();
    const value = latest as T;
    dirty = false;
    failed = false;
    report('saving');
    const task = (keepalive ? sendKeepalive(value) : send(value)).then(
      () => {
        inflight = null;
        if (dirty) {
          if (timer === null) void run();
        } else {
          report('saved');
        }
      },
      (error: unknown) => {
        inflight = null;
        dirty = true;
        failed = true;
        report('error', error);
      },
    );
    inflight = task;
    return task;
  };

  return {
    notify(value) {
      if (disposed) return;
      latest = value;
      dirty = true;
      failed = false;
      report('saving');
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        void run();
      }, delayMs);
    },
    retry() {
      if (dirty && !inflight) {
        failed = false;
        void run();
      }
    },
    retryIfFailed() {
      if (!failed || !dirty || inflight || disposed) return false;
      failed = false;
      void run();
      return true;
    },
    async flush() {
      clearTimer();
      for (;;) {
        if (inflight) {
          await inflight;
        } else if (dirty && !failed) {
          await run();
        } else {
          return;
        }
      }
    },
    hide() {
      if (!dirty || disposed) return;
      clearTimer();
      // 有請求在路上：它完成後 dirty 且沒有計時，會立刻接著送最新值。
      if (!inflight) void run(true);
    },
    close() {
      if (!dirty || disposed) return;
      clearTimer();
      if (!inflight) {
        void run(true);
        return;
      }
      const value = latest as T;
      dirty = false;
      sendKeepalive(value).then(
        () => {
          if (!inflight && !dirty) report('saved');
        },
        (error: unknown) => {
          dirty = true;
          failed = true;
          report('error', error);
        },
      );
    },
    dispose() {
      disposed = true;
      clearTimer();
    },
  };
}
