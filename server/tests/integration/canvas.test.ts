import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, errorCode, type Harness } from './helpers.ts';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.pool.query('TRUNCATE users CASCADE');
});

function state(brandName: string): Record<string, unknown> {
  return {
    brandName,
    targetAudience: { description: '描述', type: '小白' },
    brandMessages: [{ id: 'msg-1', dimension: '推薦率', text: '一傳千里' }],
    mots: [
      {
        id: 'mot-1',
        dimension: '推薦率',
        elementWho: 'who',
        elementContext: 'ctx',
        elementFeeling: 'feel',
        peakEndTag: '最終',
        linkedMessageId: 'msg-1',
        cognitiveSystem: '系統二',
        emotionalMotive: '大理念為他人',
        growthType: '存量',
      },
    ],
    x3Canvas: { '3': '第三格' },
    x3SelectedMotId: 'mot-1',
  };
}

describe('畫布', () => {
  it('沒存過回 null；存了再讀內容相同；後寫的覆蓋先寫的', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    expect(await (await c.get('/api/canvas')).json()).toEqual({ state: null, updatedAt: null });

    const first = await c.put('/api/canvas', { state: state('第一版') });
    expect(first.status).toBe(200);
    expect(typeof ((await first.json()) as { updatedAt: string }).updatedAt).toBe('string');
    const read = (await (await c.get('/api/canvas')).json()) as { state: unknown; updatedAt: string };
    expect(read.state).toEqual(state('第一版'));
    expect(Number.isNaN(Date.parse(read.updatedAt))).toBe(false);

    await c.put('/api/canvas', { state: state('第二版') });
    expect(((await (await c.get('/api/canvas')).json()) as { state: { brandName: string } }).state.brandName).toBe('第二版');
    expect((await h.pool.query('SELECT 1 FROM canvases')).rowCount).toBe(1);
  });

  it('A 存的內容 B 讀不到', async () => {
    const a = await h.makeUser({ email: 'a@example.com' });
    const b = await h.makeUser({ email: 'b@example.com' });
    const ca = h.client();
    const cb = h.client();
    await ca.login(a.email);
    await cb.login(b.email);
    await ca.put('/api/canvas', { state: state('A 的畫布') });
    expect(await (await cb.get('/api/canvas')).json()).toEqual({ state: null, updatedAt: null });
    await cb.put('/api/canvas', { state: state('B 的畫布') });
    expect(((await (await ca.get('/api/canvas')).json()) as { state: { brandName: string } }).state.brandName).toBe('A 的畫布');
  });

  it('非法內容回 400 invalid_state，且不會覆蓋既有內容', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    await c.put('/api/canvas', { state: state('好的') });
    const badEnum = state('x');
    (badEnum.targetAudience as { type: string }).type = '小綠';
    for (const body of [{ state: badEnum }, { state: 'nope' }, { state: null }, {}, { state: { ...state('x'), mots: Array(9).fill(null) } }]) {
      const res = await c.put('/api/canvas', body);
      expect(res.status).toBe(400);
      expect(await errorCode(res)).toBe('invalid_state');
    }
    expect(((await (await c.get('/api/canvas')).json()) as { state: { brandName: string } }).state.brandName).toBe('好的');
  });

  it('多餘欄位在儲存前被去掉', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    await c.put('/api/canvas', { state: { ...state('x'), injected: 'evil' } });
    const read = (await (await c.get('/api/canvas')).json()) as { state: Record<string, unknown> };
    expect(read.state).not.toHaveProperty('injected');
  });

  it('PUT 缺少 CSRF 標頭回 403', async () => {
    const user = await h.makeUser();
    const c = h.client();
    await c.login(user.email);
    const res = await c.put('/api/canvas', { state: state('x') }, { csrf: false });
    expect(res.status).toBe(403);
  });
});
