import { useState, useEffect, useCallback } from 'react';
import { setDraftOwner } from '@/lib/agentDrafts'
import { apiFetch } from '@/lib/api';
import {
  clearAuthSession,
  getAuthToken,
  setRegisteredToken,
} from '@/lib/authStorage';

interface User { id: string; email: string; is_admin: boolean; }

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchMe = useCallback(async () => {
    const token = getAuthToken();

    // No token — try dev-token auto-login (only works when ANYGARDEN_DEV=1).
    //
    // #651 — gated on import.meta.env.DEV so `vite build` folds the whole
    // branch away. The endpoint 404s unless the server runs with
    // ANYGARDEN_DEV=1, which no shipped script sets, so in a production
    // bundle this request could only ever log a 404 to the console. The
    // one combination the guard gives up ("built static assets served by
    // an ANYGARDEN_DEV=1 server") is undocumented and unused: `make dev`
    // serves through the vite dev server, where DEV is true.
    if (!token) {
      if (import.meta.env.DEV) {
        try {
          const devResp = await fetch('/api/v1/auth/dev-token');
          if (devResp.ok) {
            const data = await devResp.json();
            setRegisteredToken(data.token);
            setDraftOwner(data.user);
            setUser(data.user);
            setLoading(false);
            return;
          }
        } catch { /* dev-token not available, normal flow */ }
      }
      setLoading(false);
      return;
    }

    try {
      const resp = await apiFetch('/api/v1/auth/me');
      if (resp.ok) {
        const current = await resp.json();
        setDraftOwner(current);
        setUser(current);
      }
      else { clearAuthSession(); setUser(null); }
    } catch { setUser(null); }
    setLoading(false);
  }, []);

  useEffect(() => { fetchMe(); }, [fetchMe]);

  const login = async (email: string, password: string) => {
    const resp = await apiFetch('/api/v1/auth/login', {
      method: 'POST', body: JSON.stringify({ email, password }),
    });
    if (!resp.ok) throw new Error((await resp.json()).detail || 'Login failed');
    const data = await resp.json();
    setRegisteredToken(data.token);
    setDraftOwner(data.user);
    setUser(data.user);
    return data;
  };

  const register = async (email: string, password: string) => {
    const resp = await apiFetch('/api/v1/auth/register', {
      method: 'POST', body: JSON.stringify({ email, password }),
    });
    if (!resp.ok) throw new Error((await resp.json()).detail || 'Registration failed');
    const data = await resp.json();
    setRegisteredToken(data.token);
    await fetchMe();
    return data;
  };

  const logout = () => {
    clearAuthSession();
    setUser(null);
    window.location.href = '/login';
  };

  return { user, loading, login, register, logout };
}
