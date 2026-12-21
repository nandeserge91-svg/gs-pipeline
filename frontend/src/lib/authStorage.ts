export const SESSION_KEY = 'afgestion.session.v1';
const LEGACY_KEY = 'token';

// Le serveur vérifie la signature et l'utilisateur. Cette date sert seulement
// à arrêter la session dans l'interface, y compris pour les anciens JWT de 24 h.
export function expiresAt(token: string): number {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[2]) return 0;
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const { iat, exp } = JSON.parse(atob(payload));
    if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) || exp <= iat) return 0;
    const midnight = (Math.floor(iat / 86400) + 1) * 86400; // Abidjan = UTC
    return Math.min(exp, midnight) * 1000;
  } catch {
    return 0;
  }
}

function availableStorage(name: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    const storage = window[name];
    storage.getItem(SESSION_KEY);
    return storage;
  } catch {
    return null;
  }
}

const tab = availableStorage('sessionStorage');
let storage = availableStorage('localStorage') ?? tab;
let memory: string | null = null;

function readSession(): string | null {
  try {
    return storage ? storage.getItem(SESSION_KEY) : memory;
  } catch {
    return null;
  }
}

function writeSession(value: string) {
  memory = value;
  try {
    storage?.setItem(SESSION_KEY, value);
  } catch {
    // Un navigateur qui refuse les écritures peut encore garder l'onglet actif.
    try { storage?.removeItem(SESSION_KEY); } catch { /* Accès bloqué */ }
    storage = null;
  }
  try { tab?.removeItem(LEGACY_KEY); } catch { /* Accès bloqué */ }
  try { window.localStorage.removeItem(LEGACY_KEY); } catch { /* Accès bloqué */ }
}

function currentSession(): string | null {
  const shared = readSession();
  // Une chaîne vide marque une déconnexion, même pour les anciens onglets.
  if (shared !== null) return shared || null;
  try {
    return tab?.getItem(LEGACY_KEY) ?? null;
  } catch {
    return null;
  }
}

export function getAuthToken(): string | null {
  const token = currentSession();
  if (!token || expiresAt(token) > Date.now()) return token;
  clearAuthToken(token);
  return null;
}

export function setAuthToken(token: string): void {
  const value = expiresAt(token) > Date.now() ? token : '';
  if (readSession() !== value) writeSession(value);
}

export function clearAuthToken(expected: string | null): void {
  if (currentSession() === expected) writeSession('');
}
