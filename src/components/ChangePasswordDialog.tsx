import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { KeyRound, X } from 'lucide-react';
import { changePassword } from '../api/endpoints';
import { PASSWORD_RULE_TEXT } from '../auth/passwordRules';
import FormError from './FormError';
import { btnGhost, btnPrimary, inputCls, labelCls } from './uiClasses';

interface Props {
  email: string;
  onClose: () => void;
  onSuccess: () => void;
}

const FOCUSABLE = 'button, input, select, textarea, a[href], [tabindex]';

export default function ChangePasswordDialog({ email, onClose, onSuccess }: Props) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);

  // 開啟時焦點移到第一個欄位；卸載時把焦點還給原本的觸發元素。
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    firstFieldRef.current?.focus();
    return () => opener?.focus();
  }, []);

  // Tab／Shift+Tab 在對話框內循環，不離開對話框。
  const handleTrapKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab' || !dialogRef.current) return;
    const items = Array.from(dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled,
    );
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || !dialogRef.current.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !dialogRef.current.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, submitting]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      setError('兩次輸入的新密碼不一致，請再確認一次。');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await changePassword(currentPassword, newPassword);
      onSuccess();
    } catch (err) {
      setError(err instanceof Error ? err.message : '變更密碼失敗，請稍後再試。');
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 px-4 backdrop-blur-sm">
      <div
        ref={dialogRef}
        onKeyDown={handleTrapKey}
        role="dialog"
        aria-modal="true"
        aria-labelledby="change-password-title"
        className="glass-strong neu-raised w-full max-w-md rounded-2xl p-6"
      >
        <div className="mb-4 flex items-center gap-2 text-slate-800">
          <KeyRound className="h-5 w-5 text-indigo-500" />
          <h2 id="change-password-title" className="text-lg font-semibold">
            變更密碼
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="關閉"
            className="ml-auto rounded-md p-1 text-slate-400 transition hover:bg-white/60 hover:text-slate-600 disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="text"
            name="username"
            autoComplete="username"
            value={email}
            readOnly
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only"
          />
          <div>
            <label htmlFor="cp-current" className={labelCls}>
              目前密碼
            </label>
            <input
              ref={firstFieldRef}
              id="cp-current"
              type="password"
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className={inputCls}
            />
          </div>
          <div>
            <label htmlFor="cp-new" className={labelCls}>
              新密碼
            </label>
            <input
              id="cp-new"
              type="password"
              autoComplete="new-password"
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className={inputCls}
            />
            <p className="mt-1 text-xs text-slate-400">密碼規則：{PASSWORD_RULE_TEXT}</p>
          </div>
          <div>
            <label htmlFor="cp-confirm" className={labelCls}>
              再輸入一次新密碼
            </label>
            <input
              id="cp-confirm"
              type="password"
              autoComplete="new-password"
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className={inputCls}
            />
          </div>

          <FormError message={error} />

          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} disabled={submitting} className={btnGhost}>
              取消
            </button>
            <button type="submit" disabled={submitting} className={btnPrimary}>
              {submitting ? '更新中…' : '更新密碼'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
