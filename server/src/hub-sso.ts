/**
 * Wiwi Hub SSO 票證驗證——純函式：無 I/O、無全域狀態，可直接單測。呼叫端是 server/src/app.ts 的
 * GET /sso/callback（帳號對應、session 建立、導向都在那邊，不在這個檔案）。
 *
 * 移植自 wiwi-inout-scan/src/hub-sso.ts，只把 audience 改成 motx-app。票證規格由 Hub 端固定：
 * HS256 的 compact JWS、共享密鑰 HUB_JWT_SECRET、claims { iss:"wiwi-hub", aud:"motx-app", sub, email, name, role, iat, exp }。
 *
 * 不使用 hono/jwt：它缺 exp 不拒，而且 base64url 解碼寬鬆（Node 的 Buffer.from(x, "base64url") 會接受
 * "+"、"/"、"="、空白與非 canonical 末字元，讓同一張票證有多種寫法）。這裡每一條檢查都是明確白名單；
 * 失敗時只回「原因標籤」，絕不回傳票證、密鑰或 email 的原文。
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const HUB_ISSUER = "wiwi-hub";
export const HUB_AUDIENCE = "motx-app";

/** 時鐘誤差容忍（秒）：exp 過後 30 秒內仍接受、iat 在未來 30 秒內仍接受。 */
const CLOCK_SKEW_SECONDS = 30;
/** exp - iat 的上限（秒）。Hub 實際簽 60 秒；這個上限只是擋掉「超長壽命票證」，不是 Hub 的壽命。 */
const MAX_LIFETIME_SECONDS = 600;
/** 整串票證的長度上限。Hub 的票證只有幾百字元；超過就是亂送的，連 HMAC 都不必算。 */
const MAX_TOKEN_LENGTH = 8192;

export type HubSsoFailure =
  | "malformed" // 結構、base64url、JSON、header 的 typ 不合格
  | "bad_alg" // header.alg 不是 HS256（none／HS384／HS512／RS256…一律拒）
  | "bad_signature" // 簽章不符，或密鑰未設定／不可用
  | "bad_issuer"
  | "bad_audience"
  | "expired"
  | "not_yet_valid"
  | "bad_exp_iat" // exp／iat 缺少、不是有限數字，或 exp - iat 超過 600 秒
  | "bad_email";

export type HubSsoResult = { ok: true; email: string } | { ok: false; reason: HubSsoFailure };

function fail(reason: HubSsoFailure): HubSsoResult {
  return { ok: false, reason };
}

/**
 * 密鑰是否「可用」：非空、而且前後沒有任何空白或換行。
 *
 * 只含空白、或前後帶空白／換行的值（最常見的是複製貼上多帶了結尾換行）一律視同未設定，不做
 * 「悄悄 trim 後照用」：兩端的密鑰位元組只要差一個字元，所有票證都會驗簽失敗；與其讓使用者看到一堆
 * 「票證無效」，不如讓上線黑盒（未設定 404 vs 已設定 302）就把這個手誤暴露出來。
 * server/src/env.ts 的 loadEnv 與 callback 路由都用這個函式判斷，規則只有一份。
 */
export function isUsableHubSecret(secret: unknown): secret is string {
  return typeof secret === "string" && secret !== "" && secret === secret.trim();
}

const BASE64URL_ALPHABET_RE = /^[A-Za-z0-9_-]*$/;

/**
 * 嚴格 base64url 解碼：回 null 代表不合格。
 *   1. 字母表只准 `[A-Za-z0-9_-]`：無 padding `=`、無空白、無標準 base64 的 `+`／`/`。
 *   2. 解碼後重新編碼必須與原字串逐字相同：擋掉非 canonical 的末字元，以及長度 % 4 === 1 這種
 *      不可能是合法 base64 的長度（Node 會悄悄丟掉殘缺的尾巴）。
 * 空字串視為合法（解成 0 bytes），要不要接受由呼叫端決定（header／payload 的 JSON.parse 會擋掉）。
 */
export function decodeBase64urlStrict(segment: string): Buffer | null {
  if (!BASE64URL_ALPHABET_RE.test(segment)) return null;
  const decoded = Buffer.from(segment, "base64url");
  if (decoded.toString("base64url") !== segment) return null;
  return decoded;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** 解成 JSON 物件（排除 null、陣列、純量）；UTF-8 不合法、JSON 不合法、不是物件一律回 null。 */
function parseJsonObject(bytes: Buffer): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(utf8Decoder.decode(bytes));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** email claim：必須是字串；trim＋小寫後恰好一個 `@`、兩側非空。這裡只管形狀，帳號字元規則由呼叫端處理。 */
function normalizeEmailClaim(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  const parts = email.split("@");
  if (parts.length !== 2 || parts[0] === "" || parts[1] === "") return null;
  return email;
}

/**
 * 驗證 Hub 簽發的票證。成功只回正規化（trim＋小寫）後的 email——sub／name／role 刻意不回傳：
 * 本服務的角色與姓名一律以自己的 users 表為準，不讓任何人有機會誤用 Hub 的 claim。
 *
 * 檢查順序（先驗簽、後看 claims，攻擊者在沒有密鑰時摸不到任何 claims 層級的回饋）：
 *   結構／編碼 → header（alg、typ）→ HMAC 簽章 → payload JSON → iss → aud → exp／iat → email。
 *
 * @param token 查詢字串帶來的原始票證（不可信任的輸入，型別因此是 unknown）
 * @param secret HUB_JWT_SECRET；不可用（見 isUsableHubSecret）一律視為驗不過
 * @param nowSeconds 目前時間（Unix 秒）；預設取系統時間，測試可注入
 */
export function verifyHubSsoToken(
  token: unknown,
  secret: unknown,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): HubSsoResult {
  if (!isUsableHubSecret(secret)) return fail("bad_signature");
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return fail("malformed");

  const parts = token.split(".");
  if (parts.length !== 3) return fail("malformed");
  const [headerSegment, payloadSegment, signatureSegment] = parts as [string, string, string];
  // header 與 payload 必須是非空的 JSON；空段在結構上就不合格（簽章段為空則留給下面依 alg／簽章分別判斷）。
  if (headerSegment === "" || payloadSegment === "") return fail("malformed");

  const headerBytes = decodeBase64urlStrict(headerSegment);
  const payloadBytes = decodeBase64urlStrict(payloadSegment);
  const signatureBytes = decodeBase64urlStrict(signatureSegment);
  if (!headerBytes || !payloadBytes || !signatureBytes) return fail("malformed");

  const header = parseJsonObject(headerBytes);
  if (!header) return fail("malformed");
  if (header.alg !== "HS256") return fail("bad_alg");
  if (Object.prototype.hasOwnProperty.call(header, "typ") && header.typ !== "JWT") return fail("malformed");

  const expected = createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(`${headerSegment}.${payloadSegment}`)
    .digest();
  // timingSafeEqual 在兩邊長度不同時會丟例外，所以長度不同要先判失敗。
  if (signatureBytes.length !== expected.length || !timingSafeEqual(signatureBytes, expected)) {
    return fail("bad_signature");
  }

  const claims = parseJsonObject(payloadBytes);
  if (!claims) return fail("malformed");

  if (claims.iss !== HUB_ISSUER) return fail("bad_issuer");
  // aud 只接受字串：陣列（就算只有一個元素、剛好等於本服務）一律拒。
  if (typeof claims.aud !== "string" || claims.aud !== HUB_AUDIENCE) return fail("bad_audience");

  const { exp, iat } = claims;
  if (!isFiniteNumber(exp) || !isFiniteNumber(iat)) return fail("bad_exp_iat");
  // 三個條件都寫成「必須成立」的正向式再取反：萬一 nowSeconds 是 NaN，比較全為 false，會落在拒絕這一側。
  if (!(nowSeconds <= exp + CLOCK_SKEW_SECONDS)) return fail("expired");
  if (!(iat <= nowSeconds + CLOCK_SKEW_SECONDS)) return fail("not_yet_valid");
  if (!(exp - iat <= MAX_LIFETIME_SECONDS)) return fail("bad_exp_iat");

  const email = normalizeEmailClaim(claims.email);
  if (email === null) return fail("bad_email");

  return { ok: true, email };
}
