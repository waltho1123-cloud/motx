import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { createSaveScheduler, type SaveStatus } from './saveScheduler';

interface Deferred {
  value: string;
  resolve: () => void;
  reject: (e: unknown) => void;
}

function setup(delayMs = 1000) {
  const sent: Deferred[] = [];
  const sentKeepalive: Deferred[] = [];
  const statuses: Array<{ status: SaveStatus; error?: unknown }> = [];
  const make = (list: Deferred[]) => (value: string) =>
    new Promise<void>((resolve, reject) => {
      list.push({ value, resolve, reject });
    });
  const scheduler = createSaveScheduler<string>({
    send: make(sent),
    sendKeepalive: make(sentKeepalive),
    onStatus: (status, error) => statuses.push({ status, error }),
    delayMs,
  });
  const last = () => statuses[statuses.length - 1]?.status;
  return { scheduler, sent, sentKeepalive, statuses, last };
}

describe('createSaveScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('連續 notify 只送最後一筆', async () => {
    const { scheduler, sent, last } = setup();
    scheduler.notify('a');
    scheduler.notify('b');
    scheduler.notify('c');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent.map((s) => s.value)).toEqual(['c']);
    sent[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(last()).toBe('saved');
  });

  it('儲存途中 notify 會在完成後補送，且一次只有一個請求', async () => {
    const { scheduler, sent, last } = setup();
    scheduler.notify('a');
    await vi.advanceTimersByTimeAsync(1000);
    scheduler.notify('b');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent.map((s) => s.value)).toEqual(['a']);
    sent[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((s) => s.value)).toEqual(['a', 'b']);
    sent[1].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(last()).toBe('saved');
  });

  it('send 失敗 → error 並帶錯誤物件；retry 後成功 → saved', async () => {
    const { scheduler, sent, statuses, last } = setup();
    const boom = new Error('boom');
    scheduler.notify('a');
    await vi.advanceTimersByTimeAsync(1000);
    sent[0].reject(boom);
    await vi.advanceTimersByTimeAsync(0);
    expect(last()).toBe('error');
    expect(statuses[statuses.length - 1].error).toBe(boom);
    scheduler.retry();
    expect(sent).toHaveLength(2);
    expect(sent[1].value).toBe('a');
    sent[1].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(last()).toBe('saved');
  });

  it('失敗後再 notify 會重新排程', async () => {
    const { scheduler, sent, last } = setup();
    scheduler.notify('a');
    await vi.advanceTimersByTimeAsync(1000);
    sent[0].reject(new Error('x'));
    await vi.advanceTimersByTimeAsync(0);
    scheduler.notify('b');
    expect(last()).toBe('saving');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent.map((s) => s.value)).toEqual(['a', 'b']);
  });

  it('retryIfFailed 只在失敗時重試', async () => {
    const { scheduler, sent } = setup();
    expect(scheduler.retryIfFailed()).toBe(false);
    scheduler.notify('a');
    await vi.advanceTimersByTimeAsync(1000);
    sent[0].reject(new Error('x'));
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.retryIfFailed()).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it('flush 會等到全部送完', async () => {
    const { scheduler, sent, last } = setup();
    scheduler.notify('a');
    const done = vi.fn();
    const p = scheduler.flush().then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((s) => s.value)).toEqual(['a']);
    scheduler.notify('b');
    sent[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).not.toHaveBeenCalled();
    scheduler.flush();
    await vi.advanceTimersByTimeAsync(1000);
    sent[1].resolve();
    await p;
    expect(done).toHaveBeenCalled();
    expect(last()).toBe('saved');
  });

  it('flush 失敗時會返回、不會無限迴圈', async () => {
    const { scheduler, sent, last } = setup();
    scheduler.notify('a');
    const p = scheduler.flush();
    await vi.advanceTimersByTimeAsync(0);
    sent[0].reject(new Error('x'));
    await p;
    expect(last()).toBe('error');
    expect(sent).toHaveLength(1);
  });

  it('隱藏時沒有 inflight → 走 keepalive，期間再 notify 不會並行送出', async () => {
    const { scheduler, sent, sentKeepalive, last } = setup();
    scheduler.notify('a');
    scheduler.hide();
    expect(sentKeepalive.map((s) => s.value)).toEqual(['a']);
    scheduler.notify('b');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(0);
    expect(sentKeepalive).toHaveLength(1);
    sentKeepalive[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((s) => s.value)).toEqual(['b']);
    sent[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(last()).toBe('saved');
  });

  it('隱藏時有 inflight → 不並行，inflight 結束後立刻送最新值', async () => {
    const { scheduler, sent, sentKeepalive } = setup();
    scheduler.notify('a');
    await vi.advanceTimersByTimeAsync(1000);
    scheduler.notify('b');
    scheduler.hide();
    expect(sentKeepalive).toHaveLength(0);
    expect(sent).toHaveLength(1);
    sent[0].resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((s) => s.value)).toEqual(['a', 'b']);
  });

  it('關閉時有 inflight → 另外送 keepalive', async () => {
    const { scheduler, sent, sentKeepalive } = setup();
    scheduler.notify('a');
    await vi.advanceTimersByTimeAsync(1000);
    scheduler.notify('b');
    scheduler.close();
    expect(sent).toHaveLength(1);
    expect(sentKeepalive.map((s) => s.value)).toEqual(['b']);
  });

  it('關閉時沒有 inflight → 走 keepalive', async () => {
    const { scheduler, sent, sentKeepalive } = setup();
    scheduler.notify('a');
    scheduler.close();
    expect(sentKeepalive.map((s) => s.value)).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toHaveLength(0);
  });

  it('dispose 後不送也不回報', async () => {
    const { scheduler, sent, sentKeepalive, statuses } = setup();
    scheduler.notify('a');
    scheduler.dispose();
    const count = statuses.length;
    await vi.advanceTimersByTimeAsync(2000);
    scheduler.notify('b');
    scheduler.hide();
    scheduler.close();
    expect(sent).toHaveLength(0);
    expect(sentKeepalive).toHaveLength(0);
    expect(statuses).toHaveLength(count);
  });
});
