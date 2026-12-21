import { CanceledError, isAxiosError } from 'axios';
import { create } from 'zustand';
import type { User } from '@/types';
import { api, authApi } from '@/lib/api';
import { clearAuthToken, expiresAt, getAuthToken, SESSION_KEY, setAuthToken } from '@/lib/authStorage';

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  restoreFailed: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  loadUser: () => Promise<void>;
}

const signedOut = {
  user: null,
  token: null,
  isAuthenticated: false,
  isLoading: false,
  restoreFailed: false,
};

// Invalide les vérifications en cours si la session change entre deux réponses.
let generation = 0;

export const useAuthStore = create<AuthState>((set, get) => ({
  ...signedOut,
  isLoading: true,

  login: async (email, password) => {
    const attempt = ++generation;
    const { user, token } = await authApi.login({ email, password });
    if (attempt !== generation || getAuthToken() !== get().token || expiresAt(token) <= Date.now()) {
      syncSession();
      throw new CanceledError('Session modifiée');
    }
    setAuthToken(token);
    set({ ...signedOut, user, token, isAuthenticated: true });
  },

  logout: () => {
    ++generation;
    clearAuthToken(get().token);
    set(signedOut);
  },

  loadUser: async () => {
    const attempt = ++generation;
    const token = getAuthToken();
    if (!token) {
      set(signedOut);
      return;
    }
    set({ ...signedOut, token, isLoading: true });
    try {
      const { user } = await authApi.getCurrentUser();
      if (attempt !== generation) return;
      if (getAuthToken() !== token) return syncSession();
      // Reprise d'un ancien onglet uniquement après validation par le serveur.
      setAuthToken(token);
      set({ user, isAuthenticated: true, isLoading: false });
    } catch (error) {
      if (attempt !== generation) return;
      if (getAuthToken() !== token) return syncSession();
      if (isAxiosError(error) && error.response?.status === 401) return get().logout();
      set({ restoreFailed: true, isLoading: false });
    }
  },
}));

function syncSession() {
  const state = useAuthStore.getState();
  const token = getAuthToken();
  if (token === state.token) return;
  if (state.isAuthenticated && token) {
    // Fermer les formulaires et les actions différées du compte précédent.
    window.location.replace('/');
    return;
  }
  void state.loadUser();
}

// Toujours utiliser l'identité de l'onglet qui a initié l'action. Une écriture
// en attente ne doit jamais partir sous le compte d'un autre onglet.
api.interceptors.request.use(config => {
  if (config.url === '/auth/login') return config;
  const { token } = useAuthStore.getState();
  if (!token || token !== getAuthToken()) {
    syncSession();
    throw new CanceledError('Session modifiée');
  }
  config.headers.Authorization = 'Bearer ' + token;
  return config;
}, error => { throw error; }, { synchronous: true });

api.interceptors.response.use(
  response => {
    const { config } = response;
    if (config.url !== '/auth/login' && config.headers.Authorization !== 'Bearer ' + getAuthToken()) {
      syncSession();
      throw new CanceledError('Session modifiée');
    }
    return response;
  },
  error => {
    const { token, logout } = useAuthStore.getState();
    if (token && isAxiosError(error) && error.response?.status === 401 &&
        error.config?.headers.Authorization === 'Bearer ' + token) {
      if (getAuthToken() === token) logout();
      else syncSession();
    }
    return Promise.reject(error);
  },
);

export function watchSession(clearCache: () => void) {
  let timer: number | undefined;
  const scheduleExpiry = (token: string | null) => {
    window.clearTimeout(timer);
    if (token) timer = window.setTimeout(syncSession, Math.max(0, expiresAt(token) - Date.now()) + 50);
  };
  const unsubscribe = useAuthStore.subscribe((state, previous) => {
    if (state.token !== previous.token) {
      clearCache();
      scheduleExpiry(state.token);
    }
  });
  const onStorage = (event: StorageEvent) => {
    if (event.key === SESSION_KEY || event.key === null) syncSession();
  };
  const onReconnect = () => {
    const state = useAuthStore.getState();
    if (state.restoreFailed) void state.loadUser();
    else syncSession();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('online', onReconnect);
  window.addEventListener('pageshow', syncSession);
  window.addEventListener('focus', syncSession);
  document.addEventListener('visibilitychange', syncSession);
  scheduleExpiry(useAuthStore.getState().token);
  void useAuthStore.getState().loadUser();
  return () => {
    unsubscribe();
    window.clearTimeout(timer);
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('online', onReconnect);
    window.removeEventListener('pageshow', syncSession);
    window.removeEventListener('focus', syncSession);
    document.removeEventListener('visibilitychange', syncSession);
  };
}










