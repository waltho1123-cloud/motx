import {
  COGNITIVE_SYSTEMS,
  DIMENSIONS,
  EMOTIONAL_MOTIVES,
  GROWTH_TYPES,
  MAX_MESSAGES_PER_DIMENSION,
  MAX_MOTS,
  PEAK_END_TAGS,
  TA_TYPES,
  TEXT_LIMITS,
  type AppState,
  type BrandMessage,
  type MOT,
} from '../../src/types.ts';

const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const X3_KEY_RE = /^[1-9][0-9]?$/;

export type CanvasResult = { ok: true; state: AppState } | { ok: false };

const INVALID: CanvasResult = { ok: false };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

/**
 * 字串欄位：先正規化，再檢查長度（以字元數計）。
 * 移除 NUL、把孤立代理對換成 U+FFFD，因為 jsonb 不收這兩種內容；
 * 整份拒絕的話，使用者之後所有編輯都會存不進去。
 */
function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replaceAll('\u0000', '').replace(/\p{Cs}/gu, '\uFFFD');
  return codePointLength(cleaned) > max ? null : cleaned;
}

function oneOf<T extends string>(list: readonly T[], value: unknown): T | null {
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;
}

function id(value: unknown): string | null {
  return typeof value === 'string' && ID_RE.test(value) ? value : null;
}

function idOrEmpty(value: unknown): string | null {
  return value === '' ? '' : id(value);
}

/**
 * 驗證並正規化畫布內容：只保留 AppState 定義的欄位（多餘欄位丟掉），其餘任何不合規定都拒絕。
 * 回傳的是全新物件，不與輸入共用參考。
 */
export function validateCanvasState(input: unknown): CanvasResult {
  if (!isRecord(input)) return INVALID;

  const brandName = text(input.brandName, TEXT_LIMITS.brandName);
  if (brandName === null) return INVALID;

  const ta = input.targetAudience;
  if (!isRecord(ta)) return INVALID;
  const taDescription = text(ta.description, TEXT_LIMITS.taDescription);
  const taType = oneOf(TA_TYPES, ta.type);
  if (taDescription === null || taType === null) return INVALID;

  if (!Array.isArray(input.brandMessages)) return INVALID;
  const perDimension = new Map<string, number>();
  const brandMessages: BrandMessage[] = [];
  for (const raw of input.brandMessages as unknown[]) {
    if (!isRecord(raw)) return INVALID;
    const msgId = id(raw.id);
    const dimension = oneOf(DIMENSIONS, raw.dimension);
    const msgText = text(raw.text, TEXT_LIMITS.messageText);
    if (msgId === null || dimension === null || msgText === null) return INVALID;
    const count = (perDimension.get(dimension) ?? 0) + 1;
    if (count > MAX_MESSAGES_PER_DIMENSION) return INVALID;
    perDimension.set(dimension, count);
    brandMessages.push({ id: msgId, dimension, text: msgText });
  }

  if (!Array.isArray(input.mots) || input.mots.length > MAX_MOTS) return INVALID;
  const mots: MOT[] = [];
  for (const raw of input.mots as unknown[]) {
    if (!isRecord(raw)) return INVALID;
    const motId = id(raw.id);
    const dimension = oneOf(DIMENSIONS, raw.dimension);
    const elementWho = text(raw.elementWho, TEXT_LIMITS.motText);
    const elementContext = text(raw.elementContext, TEXT_LIMITS.motText);
    const elementFeeling = text(raw.elementFeeling, TEXT_LIMITS.motText);
    const peakEndTag = oneOf(PEAK_END_TAGS, raw.peakEndTag);
    const linkedMessageId = idOrEmpty(raw.linkedMessageId);
    const cognitiveSystem = oneOf(COGNITIVE_SYSTEMS, raw.cognitiveSystem);
    const emotionalMotive = oneOf(EMOTIONAL_MOTIVES, raw.emotionalMotive);
    const growthType = oneOf(GROWTH_TYPES, raw.growthType);
    if (
      motId === null ||
      dimension === null ||
      elementWho === null ||
      elementContext === null ||
      elementFeeling === null ||
      peakEndTag === null ||
      linkedMessageId === null ||
      cognitiveSystem === null ||
      emotionalMotive === null ||
      growthType === null
    ) {
      return INVALID;
    }
    mots.push({
      id: motId,
      dimension,
      elementWho,
      elementContext,
      elementFeeling,
      peakEndTag,
      linkedMessageId,
      cognitiveSystem,
      emotionalMotive,
      growthType,
    });
  }

  if (!isRecord(input.x3Canvas)) return INVALID;
  const x3Canvas: Record<number, string> = {};
  for (const [key, raw] of Object.entries(input.x3Canvas)) {
    if (!X3_KEY_RE.test(key) || Number(key) > 26) return INVALID;
    const value = text(raw, TEXT_LIMITS.x3Cell);
    if (value === null) return INVALID;
    x3Canvas[Number(key)] = value;
  }

  const x3SelectedMotId = idOrEmpty(input.x3SelectedMotId);
  if (x3SelectedMotId === null) return INVALID;

  return {
    ok: true,
    state: {
      brandName,
      targetAudience: { description: taDescription, type: taType },
      brandMessages,
      mots,
      x3Canvas,
      x3SelectedMotId,
    },
  };
}
