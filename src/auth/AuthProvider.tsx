import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { getMe, login as apiLogin, logout as apiLogout } from '../api/endpoints';
import { setUnauthenticatedHandler } from '../api/client';
import { AuthContext, type AuthContextValue, type AuthStatus } from './authContext';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>({ kind: 'loading' });

  useEffect(() => {
    let cancelled = false;
    setUnauthenticatedHandler(() =>
      setStatus((prev) =>
        prev.kind === 'authenticated' ? { kind: 'anonymous', reason: 'expired' } : prev.kind === 'anonymous' ? prev : { kind: 'anonymous' },
      ),
    );
    getMe().then(
      (user) => {
        if (!cancelled) setStatus({ kind: 'authenticated', user });
      },
      () => {
        if (!cancelled) setStatus({ kind: 'anonymous' });
      },
    );
    return () => {
      cancelled = true;
      setUnauthenticatedHandler(null);
    };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const user = await apiLogin(email, password);
    setStatus({ kind: 'authenticated', user });
  }, []);

  const logout = useCallback(async () => {
    await apiLogout();
    setStatus({ kind: 'anonymous' });
  }, []);

  const refreshUser = useCallback(async () => {
    const user = await getMe();
    setStatus({ kind: 'authenticated', user });
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ status, login, logout, refreshUser }),
    [status, login, logout, refreshUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
