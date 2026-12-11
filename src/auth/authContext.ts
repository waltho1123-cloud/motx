import { createContext, useContext } from 'react';
import type { User } from '../api/endpoints';

export type AuthStatus =
  | { kind: 'loading' }
  /** reason = 'expired'：已登入後因 401 被送回登入頁（不是初次載入或主動登出）。 */
  | { kind: 'anonymous'; reason?: 'expired' }
  | { kind: 'authenticated'; user: User };

export interface AuthContextValue {
  status: AuthStatus;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  /** 重新向伺服器取得目前使用者（例如管理員改了自己的資料之後）。 */
  refreshUser: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
