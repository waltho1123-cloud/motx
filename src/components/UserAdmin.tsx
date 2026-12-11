import { Fragment, useCallback, useEffect, useState } from 'react';
import { Plus, RefreshCw, Users } from 'lucide-react';
import {
  createUser,
  deleteUser,
  listUsers,
  updateUser,
  type AdminUser,
} from '../api/endpoints';
import { ApiError } from '../api/client';
import { useAuth } from '../auth/authContext';
import FormError from './FormError';
import { btnGhost, btnPrimary } from './uiClasses';
import { ConfirmPanel, CreateUserForm, EditUserForm, SetPasswordForm } from './UserForms';

type PanelMode = 'edit' | 'password' | 'removePassword' | 'delete';
interface Panel {
  userId: string;
  mode: PanelMode;
}

function formatTime(iso: string | null): string {
  if (iso === null) return '尚未登入';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-TW', { hour12: false });
}

export default function UserAdmin() {
  const { status, refreshUser } = useAuth();
  const selfId = status.kind === 'authenticated' ? status.user.id : '';

  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setUsers(await listUsers());
      setListError(null);
    } catch (err) {
      setListError(err instanceof Error ? err.message : '無法載入使用者列表。');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** 執行一個寫入操作；失敗時 throw 給表單顯示，成功後重新載入列表。 */
  const perform = async (action: () => Promise<unknown>, affectsSelf: boolean) => {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      setPanel(null);
      setCreating(false);
      await load();
      if (affectsSelf) {
        try {
          await refreshUser();
        } catch {
          // 自己的資料取不到（例如連線已失效）時，401 會由全域處理回到登入頁
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'not_found') {
        // 對象已被別的管理員刪除：關掉面板、重新載入，並留下可見說明。
        setPanel(null);
        await load();
        setNotice('這位使用者已不存在（可能已被其他管理員刪除），列表已重新載入。');
        return;
      }
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const openPanel = (userId: string, mode: PanelMode) => {
    setCreating(false);
    setPanel({ userId, mode });
  };

  const renderPanel = (user: AdminUser, mode: PanelMode) => {
    const close = () => setPanel(null);
    const isSelf = user.id === selfId;
    switch (mode) {
      case 'edit':
        return (
          <EditUserForm
            key={`${user.id}|${user.name}|${user.email}|${user.role}|${user.isActive}`}
            user={user}
            isSelf={isSelf}
            busy={busy}
            onCancel={close}
            onSubmit={(patch) => perform(() => updateUser(user.id, patch), isSelf)}
          />
        );
      case 'password':
        return (
          <SetPasswordForm
            user={user}
            busy={busy}
            onCancel={close}
            onSubmit={(password) => perform(() => updateUser(user.id, { password }), isSelf)}
          />
        );
      case 'removePassword':
        return (
          <ConfirmPanel
            title={`移除「${user.name}」的密碼`}
            description="移除後，這位使用者只能經 Wiwi Hub 登入，目前已登入的連線也會被登出。之後可以再由管理員重新設定密碼。"
            confirmLabel="確認移除密碼"
            busyLabel="移除中…"
            busy={busy}
            onCancel={close}
            onConfirm={() => perform(() => updateUser(user.id, { password: null }), isSelf)}
          />
        );
      case 'delete':
        return (
          <ConfirmPanel
            title={`刪除「${user.name}」`}
            description={`確定要刪除 ${user.email} 嗎？會一併刪除這位使用者的畫布，且無法復原。`}
            confirmLabel="確認刪除"
            busyLabel="刪除中…"
            busy={busy}
            onCancel={close}
            onConfirm={() => perform(() => deleteUser(user.id), false)}
          />
        );
    }
  };

  return (
    <div className="space-y-6">
      <section className="glass neu-raised rounded-2xl p-6">
        <div className="mb-4 flex flex-wrap items-center gap-2 text-slate-800">
          <Users className="h-5 w-5 text-indigo-500" />
          <h2 className="text-lg font-semibold">使用者管理</h2>
          <div className="ml-auto flex gap-2">
            <button
              type="button"
              onClick={() => void load()}
              disabled={busy}
              className={btnGhost}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新整理
            </button>
            <button
              type="button"
              onClick={() => {
                setPanel(null);
                setCreating(true);
              }}
              disabled={busy || creating}
              className={btnPrimary}
            >
              <Plus className="h-4 w-4" />
              新增使用者
            </button>
          </div>
        </div>

        {creating && (
          <div className="mb-4">
            <CreateUserForm
              busy={busy}
              onCancel={() => setCreating(false)}
              onSubmit={(input) => perform(() => createUser(input), false)}
            />
          </div>
        )}

        <FormError message={listError} />
        {notice && (
          <p role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-sm text-amber-700">
            {notice}
          </p>
        )}

        {users === null && listError === null && (
          <p className="text-sm text-slate-500">載入使用者列表中…</p>
        )}

        {users !== null && (
          <>
            <p className="mb-2 text-xs text-slate-400 min-[960px]:hidden">可左右滑動查看完整內容</p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200/70 text-xs text-slate-500">
                    <th className="min-w-[8rem] px-3 py-2 font-medium">姓名</th>
                    <th className="px-3 py-2 font-medium">Email</th>
                    <th className="px-3 py-2 font-medium">角色</th>
                    <th className="px-3 py-2 font-medium">狀態</th>
                    <th className="px-3 py-2 font-medium">登入方式</th>
                    <th className="px-3 py-2 font-medium">最後登入</th>
                    <th className="px-3 py-2 font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => {
                    const isSelf = user.id === selfId;
                    const active = panel?.userId === user.id ? panel.mode : null;
                    return (
                      <Fragment key={user.id}>
                        <tr className="border-b border-slate-100/70 align-top">
                          <td className="min-w-[8rem] px-3 py-2.5 font-medium text-slate-800">
                            {user.name}
                            {isSelf && (
                              <span className="ml-2 rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-semibold text-indigo-600">
                                你
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600">{user.email}</td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                                user.role === 'admin'
                                  ? 'bg-amber-500/10 text-amber-600'
                                  : 'bg-slate-500/10 text-slate-600'
                              }`}
                            >
                              {user.role === 'admin' ? '管理員' : '一般使用者'}
                            </span>
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                                user.isActive
                                  ? 'bg-emerald-500/10 text-emerald-600'
                                  : 'bg-red-500/10 text-red-500'
                              }`}
                            >
                              {user.isActive ? '啟用' : '停用'}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-slate-600">
                            {user.hasPassword ? '有密碼' : '僅 Wiwi Hub'}
                          </td>
                          <td className="px-3 py-2.5 text-slate-500">{formatTime(user.lastLoginAt)}</td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => openPanel(user.id, 'edit')}
                                className={btnGhost}
                              >
                                編輯
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => openPanel(user.id, 'password')}
                                className={btnGhost}
                              >
                                {user.hasPassword ? '重設密碼' : '設定密碼'}
                              </button>
                              {user.hasPassword && !isSelf && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => openPanel(user.id, 'removePassword')}
                                  className={btnGhost}
                                >
                                  移除密碼
                                </button>
                              )}
                              {!isSelf && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => openPanel(user.id, 'delete')}
                                  className={`${btnGhost} text-red-500 hover:text-red-600`}
                                >
                                  刪除
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {active && (
                          <tr className="border-b border-slate-100/70 bg-white/40">
                            <td colSpan={7} className="px-4 py-4">
                              {renderPanel(user, active)}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
