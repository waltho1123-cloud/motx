import { useState, type FormEvent, type ReactNode } from 'react';
import type { AdminUser, CreateUserInput, Role, UpdateUserInput } from '../api/endpoints';
import { PASSWORD_RULE_TEXT } from '../auth/passwordRules';
import FormError from './FormError';
import { btnDanger, btnGhost, btnPrimary, inputSmCls, labelCls } from './uiClasses';

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : '操作失敗，請稍後再試。';
}

/** 表單共用：執行送出動作，失敗時把訊息留在表單內。 */
function useSubmit(onSubmit: () => Promise<void>) {
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setError(null);
    try {
      await onSubmit();
    } catch (err) {
      setError(messageOf(err));
    }
  };
  return { error, submit };
}

function RoleSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: Role;
  onChange: (role: Role) => void;
}) {
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value === 'admin' ? 'admin' : 'user')}
      className={inputSmCls}
    >
      <option value="user">一般使用者</option>
      <option value="admin">管理員</option>
    </select>
  );
}

function Field({ htmlFor, label, children }: { htmlFor: string; label: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className={labelCls}>
        {label}
      </label>
      {children}
    </div>
  );
}

interface BusyProps {
  busy: boolean;
  onCancel: () => void;
}

export function CreateUserForm({
  busy,
  onCancel,
  onSubmit,
}: BusyProps & { onSubmit: (input: CreateUserInput) => Promise<void> }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('user');
  const [password, setPassword] = useState('');
  const { error, submit } = useSubmit(() => {
    const input: CreateUserInput = { name, email, role };
    if (password !== '') input.password = password;
    return onSubmit(input);
  });

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submit();
  };

  return (
    <form onSubmit={handleSubmit} className="glass neu-flat space-y-4 rounded-xl p-4">
      <h3 className="text-sm font-semibold text-slate-700">新增使用者</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field htmlFor="new-name" label="姓名">
          <input
            id="new-name"
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputSmCls}
          />
        </Field>
        <Field htmlFor="new-email" label="Email">
          <input
            id="new-email"
            type="email"
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={inputSmCls}
          />
        </Field>
        <Field htmlFor="new-role" label="角色">
          <RoleSelect id="new-role" value={role} onChange={setRole} />
        </Field>
        <Field htmlFor="new-password" label="密碼（可留空）">
          <input
            id="new-password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={inputSmCls}
          />
        </Field>
      </div>
      <p className="text-xs text-slate-500">
        密碼留空＝這位使用者只能經 Wiwi Hub 登入。密碼規則：{PASSWORD_RULE_TEXT}。
      </p>
      <FormError message={error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className={btnGhost}>
          取消
        </button>
        <button type="submit" disabled={busy} className={btnPrimary}>
          {busy ? '建立中…' : '建立使用者'}
        </button>
      </div>
    </form>
  );
}

export function EditUserForm({
  user,
  isSelf,
  busy,
  onCancel,
  onSubmit,
}: BusyProps & {
  user: AdminUser;
  /** 編輯的是自己：停用選項設為 disabled（只是防手滑的介面保護）。 */
  isSelf: boolean;
  onSubmit: (patch: UpdateUserInput) => Promise<void>;
}) {
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [role, setRole] = useState<Role>(user.role);
  const [isActive, setIsActive] = useState(user.isActive);
  const [notice, setNotice] = useState<string | null>(null);
  const { error, submit } = useSubmit(() => {
    const patch: UpdateUserInput = {};
    if (name !== user.name) patch.name = name;
    if (email !== user.email) patch.email = email;
    if (role !== user.role) patch.role = role;
    if (isActive !== user.isActive) patch.isActive = isActive;
    if (Object.keys(patch).length === 0) {
      setNotice('沒有任何變更。');
      return Promise.resolve();
    }
    setNotice(null);
    return onSubmit(patch);
  });

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submit();
  };
  const id = `edit-${user.id}`;

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <h3 className="text-sm font-semibold text-slate-700">編輯：{user.name}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field htmlFor={`${id}-name`} label="姓名">
          <input
            id={`${id}-name`}
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputSmCls}
          />
        </Field>
        <Field htmlFor={`${id}-email`} label="Email">
          <input
            id={`${id}-email`}
            type="email"
            autoComplete="off"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={inputSmCls}
          />
        </Field>
        <Field htmlFor={`${id}-role`} label="角色">
          <RoleSelect id={`${id}-role`} value={role} onChange={setRole} />
        </Field>
        <Field htmlFor={`${id}-active`} label="狀態">
          <select
            id={`${id}-active`}
            value={isActive ? 'active' : 'inactive'}
            onChange={(e) => setIsActive(e.target.value === 'active')}
            className={inputSmCls}
          >
            <option value="active">啟用</option>
            <option value="inactive" disabled={isSelf}>
              停用（會讓對方立刻登出）
            </option>
          </select>
          {isSelf && <p className="mt-1 text-xs text-slate-400">不能停用自己</p>}
        </Field>
      </div>
      {notice && <p className="text-sm text-slate-500">{notice}</p>}
      <FormError message={error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className={btnGhost}>
          取消
        </button>
        <button type="submit" disabled={busy} className={btnPrimary}>
          {busy ? '儲存中…' : '儲存變更'}
        </button>
      </div>
    </form>
  );
}

export function SetPasswordForm({
  user,
  busy,
  onCancel,
  onSubmit,
}: BusyProps & { user: AdminUser; onSubmit: (password: string) => Promise<void> }) {
  const [password, setPassword] = useState('');
  const { error, submit } = useSubmit(() => onSubmit(password));
  const id = `pw-${user.id}`;

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submit();
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <h3 className="text-sm font-semibold text-slate-700">
        {user.hasPassword ? '重設密碼' : '設定密碼'}：{user.name}
      </h3>
      <Field htmlFor={id} label="新密碼">
        <input
          id={id}
          type="password"
          autoComplete="new-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={inputSmCls}
        />
      </Field>
      <p className="text-xs text-slate-500">
        密碼規則：{PASSWORD_RULE_TEXT}。設定後，這位使用者目前已登入的連線會被登出。
      </p>
      <FormError message={error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className={btnGhost}>
          取消
        </button>
        <button type="submit" disabled={busy} className={btnPrimary}>
          {busy ? '設定中…' : '設定密碼'}
        </button>
      </div>
    </form>
  );
}

export function ConfirmPanel({
  title,
  description,
  confirmLabel,
  busyLabel,
  busy,
  onCancel,
  onConfirm,
}: BusyProps & {
  title: string;
  description: string;
  confirmLabel: string;
  busyLabel: string;
  onConfirm: () => Promise<void>;
}) {
  const { error, submit } = useSubmit(onConfirm);
  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold text-red-600">{title}</h3>
      <p className="text-sm text-slate-600">{description}</p>
      <FormError message={error} />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className={btnGhost}>
          取消
        </button>
        <button type="button" onClick={() => void submit()} disabled={busy} className={btnDanger}>
          {busy ? busyLabel : confirmLabel}
        </button>
      </div>
    </div>
  );
}
