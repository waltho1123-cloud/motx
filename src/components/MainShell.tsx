import { useEffect, useState } from 'react';
import {
  Settings,
  Zap,
  BarChart3,
  Users,
  User as UserIcon,
  KeyRound,
  LogOut,
  CheckCircle2,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import type { User } from '../api/endpoints';
import { useAuth } from '../auth/authContext';
import { useAppContext } from '../context/useAppContext';
import { useAutoSave } from '../hooks/useAutoSave';
import StrategySetup from './StrategySetup';
import MOTDesign from './MOTDesign';
import Visualization from './Visualization';
import UserAdmin from './UserAdmin';
import ChangePasswordDialog from './ChangePasswordDialog';
import { btnDanger, btnGhost } from './uiClasses';

const TABS = [
  { id: 'strategy', label: '戰略設定', sublabel: '選對人．說對話', icon: Settings },
  { id: 'mot', label: 'MOT 設計', sublabel: '做對事', icon: Zap },
  { id: 'viz', label: '可視化輸出', sublabel: '品牌輪．X3 畫布', icon: BarChart3 },
] as const;

const ADMIN_TAB = { id: 'users', label: '使用者管理', sublabel: '帳號．權限', icon: Users } as const;

type TabId = (typeof TABS)[number]['id'] | typeof ADMIN_TAB.id;

export default function MainShell({ user }: { user: User }) {
  const { logout } = useAuth();
  const { state } = useAppContext();
  const save = useAutoSave(state);
  const [activeTab, setActiveTab] = useState<TabId>('strategy');
  const [showPasswordDialog, setShowPasswordDialog] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  const isAdmin = user.role === 'admin';
  const tabs = isAdmin ? [...TABS, ADMIN_TAB] : TABS;
  // 管理員被降級後 activeTab 可能還停在已不存在的 'users'，用推導值退回第一個分頁。
  const effectiveTab: TabId = activeTab === 'users' && !isAdmin ? 'strategy' : activeTab;

  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const doLogout = async () => {
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await logout();
    } catch (err) {
      setLogoutError(err instanceof Error ? err.message : '登出失敗，請稍後再試。');
      setLoggingOut(false);
    }
  };

  const handleLogoutClick = async () => {
    setLoggingOut(true);
    setLogoutError(null);
    const allSaved = await save.flush();
    if (!allSaved) {
      setLoggingOut(false);
      setConfirmLogout(true);
      return;
    }
    await doLogout();
  };

  return (
    <div className="min-h-screen">
      {/* 頂部導覽 */}
      <header className="glass-strong sticky top-0 z-30 border-b border-white/30">
        <div className="mx-auto max-w-6xl px-4">
          <div className="flex min-h-16 flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-indigo-600 text-sm font-black text-white shadow-md">
                M
              </div>
              <div>
                <h1 className="text-base font-bold leading-tight text-slate-800">
                  MOTX 峰值體驗
                </h1>
                <p className="text-[10px] leading-tight text-slate-400">
                  戰略設計畫布系統
                </p>
              </div>
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="flex items-center gap-1 text-slate-600">
                <UserIcon className="h-4 w-4 text-slate-400" />
                {user.name}
              </span>

              <span
                role="status"
                className={`flex max-w-md flex-wrap items-center gap-1 text-xs ${
                  save.status === 'error' ? 'text-red-500' : 'text-slate-500'
                }`}
              >
                {save.status === 'saved' && (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                    已儲存
                  </>
                )}
                {save.status === 'saving' && (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    儲存中…
                  </>
                )}
                {save.status === 'error' && (
                  <>
                    <AlertTriangle className="h-3.5 w-3.5" />
                    {save.errorMessage ?? '儲存失敗'}
                    <button
                      type="button"
                      onClick={save.retry}
                      className="ml-1 rounded-md border border-red-200 bg-white/60 px-2 py-0.5 text-xs font-medium text-red-600 transition hover:bg-white"
                    >
                      重試
                    </button>
                  </>
                )}
              </span>

              {user.hasPassword && (
                <button
                  type="button"
                  onClick={() => setShowPasswordDialog(true)}
                  className={btnGhost}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  變更密碼
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleLogoutClick()}
                disabled={loggingOut}
                className={btnGhost}
              >
                <LogOut className="h-3.5 w-3.5" />
                登出
              </button>
            </div>
          </div>

          {confirmLogout && (
            <div
              role="alert"
              className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50/80 px-3 py-2 text-sm text-red-600"
            >
              <span>有變更尚未儲存成功，現在登出會遺失這些變更。</span>
              <button
                type="button"
                onClick={() => setConfirmLogout(false)}
                disabled={loggingOut}
                className={btnGhost}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void doLogout()}
                disabled={loggingOut}
                className={btnDanger}
              >
                仍要登出
              </button>
            </div>
          )}
          {logoutError && (
            <p role="alert" className="mb-2 text-sm text-red-600">
              {logoutError}
            </p>
          )}

          {/* Tab 切換 */}
          <nav className="flex gap-2 -mb-px">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = effectiveTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-2 rounded-t-xl px-4 py-2.5 text-sm font-medium transition-all ${
                    isActive
                      ? 'bg-white/60 text-indigo-600 shadow-sm'
                      : 'text-slate-500 hover:bg-white/30 hover:text-slate-700'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{tab.label}</span>
                  <span
                    className={`hidden text-[10px] sm:inline ${
                      isActive ? 'text-indigo-400' : 'text-slate-400'
                    }`}
                  >
                    {tab.sublabel}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* 主內容區 */}
      <main className="mx-auto max-w-6xl px-4 py-8">
        {effectiveTab === 'strategy' && <StrategySetup />}
        {effectiveTab === 'mot' && <MOTDesign />}
        {effectiveTab === 'viz' && <Visualization />}
        {effectiveTab === 'users' && isAdmin && <UserAdmin />}
      </main>

      {showPasswordDialog && (
        <ChangePasswordDialog
          email={user.email}
          onClose={() => setShowPasswordDialog(false)}
          onSuccess={() => {
            setShowPasswordDialog(false);
            setToast('密碼已更新。');
          }}
        />
      )}

      {toast && (
        <div
          role="status"
          className="glass-strong neu-raised fixed bottom-6 right-6 z-50 flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-medium text-emerald-600"
        >
          <CheckCircle2 className="h-4 w-4" />
          {toast}
        </div>
      )}
    </div>
  );
}
