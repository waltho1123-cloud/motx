import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { getCanvas, type User } from '../api/endpoints';
import { AppProvider } from '../context/AppContext';
import { initialState } from '../context/initialState';
import type { AppState } from '../types';
import LoadingScreen from './LoadingScreen';
import MainShell from './MainShell';
import { btnPrimary } from './uiClasses';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; state: AppState };

export default function AuthedApp({ user }: { user: User }) {
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    getCanvas().then(
      (res) => {
        if (cancelled) return;
        setLoad({
          kind: 'ready',
          state: res.state ? { ...initialState, ...res.state } : initialState,
        });
      },
      (err: unknown) => {
        if (cancelled) return;
        setLoad({
          kind: 'error',
          message: err instanceof Error ? err.message : '無法載入你的畫布。',
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const retry = () => {
    setLoad({ kind: 'loading' });
    setAttempt((n) => n + 1);
  };

  if (load.kind === 'loading') return <LoadingScreen text="載入你的畫布中…" />;

  if (load.kind === 'error') {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="glass-strong neu-raised w-full max-w-sm rounded-2xl p-8 text-center">
          <h2 className="mb-2 text-base font-semibold text-slate-800">無法載入畫布</h2>
          <p role="alert" className="mb-5 text-sm text-red-600">
            {load.message}
          </p>
          <p className="mb-5 text-xs text-slate-400">
            為避免覆蓋你已儲存的內容，載入成功之前無法編輯。
          </p>
          <button type="button" onClick={retry} className={btnPrimary}>
            <RefreshCw className="h-4 w-4" />
            重試
          </button>
        </div>
      </div>
    );
  }

  return (
    <AppProvider key={user.id} initialState={load.state}>
      <MainShell user={user} />
    </AppProvider>
  );
}
