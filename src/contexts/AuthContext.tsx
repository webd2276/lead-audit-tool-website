import * as React from 'react';
import type { SessionInfo } from '../../shared/types';
import { apiFetch, ApiError, errorMessage, getCsrfToken } from '@/lib/api';

interface AuthState {
  session: SessionInfo | null;
  loading: boolean;
  error: string | null;
  login: (email: string, password: string) => Promise<SessionInfo>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = React.createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = React.useState<SessionInfo | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const refresh = React.useCallback(async () => {
    setError(null);
    try {
      const info = await apiFetch<SessionInfo>('/auth/session');
      setSession(info);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        setSession(null);
      } else {
        setSession(null);
        setError(errorMessage(caught));
      }
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  React.useEffect(() => {
    const onUnauthorized = () => setSession(null);
    window.addEventListener('dw:unauthorized', onUnauthorized);
    return () => window.removeEventListener('dw:unauthorized', onUnauthorized);
  }, []);

  const login = React.useCallback(async (email: string, password: string) => {
    const info = await apiFetch<SessionInfo>('/auth/login', { method: 'POST', body: { email, password } });
    setSession(info);
    setError(null);
    return info;
  }, []);

  const logout = React.useCallback(async () => {
    try {
      const token = getCsrfToken();
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: token ? { 'X-CSRF-Token': token } : undefined,
      });
    } catch {
      // Even if the request fails, clear local session state.
    }
    setSession(null);
  }, []);

  const value = React.useMemo<AuthState>(
    () => ({ session, loading, error, login, logout, refresh }),
    [session, loading, error, login, logout, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const context = React.useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
