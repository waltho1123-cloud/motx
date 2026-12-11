import { isUsableHubSecret } from './hub-sso.ts';

export class EnvError extends Error {}

export interface AppEnv {
  DATABASE_URL: string;
  PORT: number;
  isProduction: boolean;
  /** 對外網址的 origin（無結尾斜線）；非 production 可為 null。 */
  APP_ORIGIN: string | null;
  BOOTSTRAP_ADMIN_EMAIL: string | null;
  BOOTSTRAP_ADMIN_PASSWORD: string | null;
  BOOTSTRAP_ADMIN_NAME: string;
  /** 不可用（未設、空白、前後帶空白）時是空字串，此時 /sso/callback 回 404。 */
  HUB_JWT_SECRET: string;
  HUB_LOGIN_URL: string | null;
  STATIC_DIR: string;
}

function optional(source: NodeJS.ProcessEnv, key: string): string | null {
  const value = source[key];
  if (value === undefined || value.trim() === '') return null;
  return value;
}

/** 錯誤訊息只講變數名稱與原因，絕不含變數的值。 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const databaseUrl = optional(source, 'DATABASE_URL');
  if (!databaseUrl) throw new EnvError('缺少環境變數 DATABASE_URL（Postgres 連線字串）');

  let port = 8787;
  const rawPort = optional(source, 'PORT');
  if (rawPort !== null) {
    port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new EnvError('環境變數 PORT 必須是 1 到 65535 的整數');
  }

  const isProduction = source.NODE_ENV === 'production';
  let appOrigin: string | null = null;
  const rawOrigin = optional(source, 'APP_ORIGIN');
  if (rawOrigin !== null) {
    try {
      const url = new URL(rawOrigin.trim());
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('protocol');
      appOrigin = url.origin;
    } catch {
      throw new EnvError('環境變數 APP_ORIGIN 不是合法的網址（例如 https://motx.wiwiapps.com）');
    }
  }
  if (isProduction && appOrigin === null) {
    throw new EnvError('NODE_ENV=production 時必須設定環境變數 APP_ORIGIN（對外網址，用於 Origin 檢查）');
  }

  let hubLoginUrl: string | null = null;
  const rawHubUrl = optional(source, 'HUB_LOGIN_URL');
  if (rawHubUrl !== null) {
    try {
      const url = new URL(rawHubUrl.trim());
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('protocol');
      hubLoginUrl = url.toString();
    } catch {
      throw new EnvError('環境變數 HUB_LOGIN_URL 不是合法的網址');
    }
  }

  const secret = source.HUB_JWT_SECRET;

  return {
    DATABASE_URL: databaseUrl,
    PORT: port,
    isProduction,
    APP_ORIGIN: appOrigin,
    BOOTSTRAP_ADMIN_EMAIL: optional(source, 'BOOTSTRAP_ADMIN_EMAIL'),
    BOOTSTRAP_ADMIN_PASSWORD: optional(source, 'BOOTSTRAP_ADMIN_PASSWORD'),
    BOOTSTRAP_ADMIN_NAME: optional(source, 'BOOTSTRAP_ADMIN_NAME')?.trim() || '管理員',
    HUB_JWT_SECRET: isUsableHubSecret(secret) ? secret : '',
    HUB_LOGIN_URL: hubLoginUrl,
    STATIC_DIR: optional(source, 'STATIC_DIR') ?? './dist',
  };
}
