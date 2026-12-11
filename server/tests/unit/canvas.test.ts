import { describe, expect, it } from 'vitest';
import { validateCanvasState } from '../../src/canvas.ts';
import { MAX_MESSAGES_PER_DIMENSION, MAX_MOTS, TEXT_LIMITS } from '../../../src/types.ts';

function mot(i: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `mot-${i}`,
    dimension: '進店率',
    elementWho: 'who',
    elementContext: 'context',
    elementFeeling: 'feeling',
    peakEndTag: '最高',
    linkedMessageId: 'msg-1',
    cognitiveSystem: '系統一',
    emotionalMotive: '五感刺激快樂',
    growthType: '增量',
    ...overrides,
  };
}

function validState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    brandName: '品牌',
    targetAudience: { description: '描述', type: '小紅' },
    brandMessages: [{ id: 'msg-1', dimension: '進店率', text: '訊息' }],
    mots: [mot(1)],
    x3Canvas: { '1': 'a', '26': 'z' },
    x3SelectedMotId: 'mot-1',
    ...overrides,
  };
}

describe('validateCanvasState', () => {
  it('合法內容通過且內容不變', () => {
    const input = validState();
    const result = validateCanvasState(input);
    expect(result).toEqual({ ok: true, state: { ...input, x3Canvas: { 1: 'a', 26: 'z' } } });
  });

  it('空畫布（空字串 id、無資料）通過', () => {
    const result = validateCanvasState(
      validState({ brandName: '', brandMessages: [], mots: [], x3Canvas: {}, x3SelectedMotId: '' }),
    );
    expect(result.ok).toBe(true);
  });

  it('多餘欄位被去掉（頂層與巢狀）', () => {
    const input = validState({
      extra: 1,
      targetAudience: { description: 'd', type: '小黑', evil: true },
      mots: [mot(1, { unknown: 'x' })],
      brandMessages: [{ id: 'm', dimension: '轉化率', text: 't', more: 1 }],
    });
    const result = validateCanvasState(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.keys(result.state).sort()).toEqual(['brandMessages', 'brandName', 'mots', 'targetAudience', 'x3Canvas', 'x3SelectedMotId']);
    expect(result.state.targetAudience).toEqual({ description: 'd', type: '小黑' });
    expect(Object.keys(result.state.mots[0]!)).not.toContain('unknown');
    expect(Object.keys(result.state.brandMessages[0]!)).not.toContain('more');
  });

  it('非物件、缺欄位被拒', () => {
    expect(validateCanvasState(null).ok).toBe(false);
    expect(validateCanvasState([]).ok).toBe(false);
    expect(validateCanvasState('x').ok).toBe(false);
    const missing = validState();
    delete missing.brandName;
    expect(validateCanvasState(missing).ok).toBe(false);
  });

  it('非法列舉被拒', () => {
    expect(validateCanvasState(validState({ targetAudience: { description: '', type: '小綠' } })).ok).toBe(false);
    expect(validateCanvasState(validState({ mots: [mot(1, { dimension: 'x' })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ mots: [mot(1, { peakEndTag: 'x' })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ mots: [mot(1, { cognitiveSystem: 'x' })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ mots: [mot(1, { emotionalMotive: 'x' })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ mots: [mot(1, { growthType: 'x' })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ brandMessages: [{ id: 'm', dimension: 'x', text: '' }] })).ok).toBe(false);
  });

  it('mots 超過上限被拒、剛好上限通過', () => {
    const ok = Array.from({ length: MAX_MOTS }, (_, i) => mot(i));
    expect(validateCanvasState(validState({ mots: ok })).ok).toBe(true);
    expect(validateCanvasState(validState({ mots: [...ok, mot(99)] })).ok).toBe(false);
  });

  it('每個維度的品牌訊息超過上限被拒', () => {
    const msgs = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, dimension: '進店率', text: 't' }));
    expect(validateCanvasState(validState({ brandMessages: msgs(MAX_MESSAGES_PER_DIMENSION) })).ok).toBe(true);
    expect(validateCanvasState(validState({ brandMessages: msgs(MAX_MESSAGES_PER_DIMENSION + 1) })).ok).toBe(false);
  });

  it('字數上限', () => {
    expect(validateCanvasState(validState({ brandName: 'a'.repeat(200) })).ok).toBe(true);
    expect(validateCanvasState(validState({ brandName: 'a'.repeat(201) })).ok).toBe(false);
    expect(validateCanvasState(validState({ brandMessages: [{ id: 'm', dimension: '進店率', text: 'a'.repeat(501) }] })).ok).toBe(false);
    expect(validateCanvasState(validState({ targetAudience: { description: 'a'.repeat(2001), type: '小紅' } })).ok).toBe(false);
    expect(validateCanvasState(validState({ mots: [mot(1, { elementWho: 'a'.repeat(2001) })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ x3Canvas: { '1': 'a'.repeat(5000) } })).ok).toBe(true);
    expect(validateCanvasState(validState({ x3Canvas: { '1': 'a'.repeat(5001) } })).ok).toBe(false);
  });

  it('NUL 被移除、孤立代理對換成 U+FFFD，而不是整份拒絕', () => {
    const r = validateCanvasState(
      validState({
        brandName: 'a\u0000b',
        targetAudience: { description: 'x\ud800y', type: '小紅' },
        brandMessages: [{ id: 'msg-1', dimension: '進店率', text: '\udc00z' }],
        x3Canvas: { '1': '\u0000\ud83d' },
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.brandName).toBe('ab');
    expect(r.state.targetAudience.description).toBe('x\uFFFDy');
    expect(r.state.brandMessages[0]!.text).toBe('\uFFFDz');
    expect(r.state.x3Canvas[1]).toBe('\uFFFD');
  });

  it('合法的代理對（表情符號）不受影響，且一個字元算一個', () => {
    const r = validateCanvasState(validState({ brandName: '😀'.repeat(TEXT_LIMITS.brandName) }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.state.brandName).toBe('😀'.repeat(TEXT_LIMITS.brandName));
    expect(validateCanvasState(validState({ brandName: '😀'.repeat(TEXT_LIMITS.brandName + 1) })).ok).toBe(false);
  });

  it('先正規化再檢查長度：上限內加上 NUL 仍可通過，超過上限仍被拒', () => {
    expect(validateCanvasState(validState({ brandName: `${'a'.repeat(TEXT_LIMITS.brandName)}\u0000\u0000` })).ok).toBe(true);
    expect(validateCanvasState(validState({ brandName: `${'a'.repeat(TEXT_LIMITS.brandName)}\ud800` })).ok).toBe(false);
  });

  it('各欄位上限就是 src/types.ts 的 TEXT_LIMITS', () => {
    const ok = (s: Record<string, unknown>): boolean => validateCanvasState(s).ok;
    expect(ok(validState({ brandName: 'a'.repeat(TEXT_LIMITS.brandName) }))).toBe(true);
    expect(ok(validState({ brandName: 'a'.repeat(TEXT_LIMITS.brandName + 1) }))).toBe(false);
    const ta = (n: number) => ({ targetAudience: { description: 'a'.repeat(n), type: '小紅' } });
    expect(ok(validState(ta(TEXT_LIMITS.taDescription)))).toBe(true);
    expect(ok(validState(ta(TEXT_LIMITS.taDescription + 1)))).toBe(false);
    const msg = (n: number) => ({ brandMessages: [{ id: 'msg-1', dimension: '進店率', text: 'a'.repeat(n) }] });
    expect(ok(validState(msg(TEXT_LIMITS.messageText)))).toBe(true);
    expect(ok(validState(msg(TEXT_LIMITS.messageText + 1)))).toBe(false);
    for (const f of ['elementWho', 'elementContext', 'elementFeeling']) {
      expect(ok(validState({ mots: [mot(1, { [f]: 'a'.repeat(TEXT_LIMITS.motText) })] }))).toBe(true);
      expect(ok(validState({ mots: [mot(1, { [f]: 'a'.repeat(TEXT_LIMITS.motText + 1) })] }))).toBe(false);
    }
    expect(ok(validState({ x3Canvas: { '1': 'a'.repeat(TEXT_LIMITS.x3Cell) } }))).toBe(true);
    expect(ok(validState({ x3Canvas: { '1': 'a'.repeat(TEXT_LIMITS.x3Cell + 1) } }))).toBe(false);
  });

  it('id 格式', () => {
    expect(validateCanvasState(validState({ mots: [mot(1, { id: 'has space' })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ mots: [mot(1, { id: 'a'.repeat(65) })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ mots: [mot(1, { id: '' })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ mots: [mot(1, { linkedMessageId: '../x' })] })).ok).toBe(false);
    expect(validateCanvasState(validState({ x3SelectedMotId: 'bad id' })).ok).toBe(false);
  });

  it('x3Canvas 的鍵必須是 1 到 26 的整數', () => {
    for (const key of ['0', '27', '01', '1.5', '-1', 'a', '__proto__', '']) {
      expect(validateCanvasState(validState({ x3Canvas: { [key]: 'x' } })).ok, key).toBe(false);
    }
    expect(validateCanvasState(validState({ x3Canvas: [] })).ok).toBe(false);
  });
});
