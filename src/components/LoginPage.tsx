import { useEffect, useState, type FormEvent } from 'react';
import { LogIn } from 'lucide-react';
import { getAuthConfig } from '../api/endpoints';
import { useAuth } from '../auth/authContext';
import FormError from './FormError';
import { btnPrimary, inputCls, labelCls } from './uiClasses';

const SSO_MESSAGES: Record<string, string> = {
  invalid: 'Wiwi Hub 登入票證無效或已逾時，請回 Hub 重新點一次。',
  no_account: '這個 Email 在 MOTX 沒有啟用中的帳號，請聯絡管理員。',
};

function readSsoNotice(): string | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('sso');
  if (value === null) return null;
  return Object.prototype.hasOwnProperty.call(SSO_MESSAGES, value) ? SSO_MESSAGES[value] : null;
}

export default function LoginPage() {
  const { login, status } = useAuth();
  const expired = status.kind === 'anonymous' && status.reason === 'expired';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ssoNotice] = useState(readSsoNotice);
  const [hubLoginUrl, setHubLoginUrl] = useState<string | null>(null);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('sso')) {
      window.history.replaceState(window.history.state, '', '/');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    getAuthConfig().then(
      (config) => {
        if (!cancelled && config.hubLoginUrl && /^https?:\/\//i.test(config.hubLoginUrl)) {
          setHubLoginUrl(config.hubLoginUrl);
        }
      },
      () => {
        // 取不到設定時只是不顯示 Hub 連結，不影響 email 登入
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await login(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登入失敗，請稍後再試。');
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-10">
      <div className="glass-strong neu-raised w-full max-w-sm rounded-2xl p-8">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-indigo-600 text-base font-black text-white shadow-md">
            M
          </div>
          <div>
            <h1 className="text-lg font-bold leading-tight text-slate-800">MOTX 峰值體驗</h1>
            <p className="text-xs leading-tight text-slate-400">戰略設計畫布系統</p>
          </div>
        </div>

        <h2 className="mb-4 text-base font-semibold text-slate-700">登入</h2>

        {expired && (
          <div className="mb-4">
            <FormError message="登入已失效，請重新登入。尚未儲存的變更可能沒有保存。" />
          </div>
        )}

        {ssoNotice && (
          <div className="mb-4">
            <FormError message={ssoNotice} />
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login-email" className={labelCls}>
              Email
            </label>
            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="login-password" className={labelCls}>
              密碼
            </label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputCls}
            />
          </div>

          <FormError message={error} />

          <button type="submit" disabled={submitting} className={`${btnPrimary} w-full py-2.5`}>
            <LogIn className="h-4 w-4" />
            {submitting ? '登入中…' : '登入'}
          </button>
        </form>

        {hubLoginUrl && (
          <div className="mt-5 border-t border-slate-200/60 pt-4 text-center">
            <a
              href={hubLoginUrl}
              className="text-sm font-medium text-indigo-600 underline-offset-2 hover:underline"
            >
              用 Wiwi Hub 登入
            </a>
            <p className="mt-1 text-xs text-slate-400">同仁可直接從 Wiwi Hub 進入</p>
          </div>
        )}
      </div>
    </div>
  );
}
