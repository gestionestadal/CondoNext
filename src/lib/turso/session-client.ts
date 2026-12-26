'use client';

export interface SessionUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  role?: string | null;
  condoId?: string | null;
  isAnonymous: boolean;
  getIdToken: () => Promise<string>;
}
export type SessionClient = { __tursoSession: true; __secondary?: boolean; currentUser: SessionUser | null };
export const browserLocalPersistence = { type: 'LOCAL' };
export const browserSessionPersistence = { type: 'SESSION' };

const clients = new WeakMap<object, SessionClient>();
const defaultKey = {};
type Listener = { client: SessionClient; callback: (user: SessionUser | null) => void };
const listeners = new Set<Listener>();
const SESSION_CACHE_KEY = 'efasSessionCachedAt';
const OFFLINE_SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export function createSessionClient(key: object = defaultKey): SessionClient {
  let client = clients.get(key);
  if (!client) {
    client = { __tursoSession: true, __secondary: Boolean((key as any).__secondary), currentUser: null };
    clients.set(key, client);
  }
  return client;
}
export async function setSessionPersistence(_client: SessionClient, _persistence: any) {}
function userFrom(value: any): SessionUser | null {
  return value ? {
    uid: String(value.userId || value.uid),
    email: value.email || null,
    displayName: value.displayName || value.name || null,
    role: value.role || null,
    condoId: value.condoId || null,
    isAnonymous: false,
    getIdToken: async () => '',
  } : null;
}
function cachedUser(): SessionUser | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem('efasSessionUser');
    const cachedAt = Number(localStorage.getItem(SESSION_CACHE_KEY));
    if (!raw || !Number.isFinite(cachedAt) || cachedAt <= 0 || Date.now() - cachedAt > OFFLINE_SESSION_MAX_AGE_MS) {
      localStorage.removeItem('efasSessionUser');
      localStorage.removeItem(SESSION_CACHE_KEY);
      return null;
    }
    return userFrom(JSON.parse(raw));
  } catch { return null; }
}
function cacheUser(user: any) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (user) {
      localStorage.setItem('efasSessionUser', JSON.stringify(user));
      localStorage.setItem(SESSION_CACHE_KEY, String(Date.now()));
    } else {
      localStorage.removeItem('efasSessionUser');
      localStorage.removeItem(SESSION_CACHE_KEY);
    }
  } catch {}
}
function notify(user: SessionUser | null) {
  for (const listener of listeners) {
    listener.client.currentUser = user;
    listener.callback(user);
  }
}
export async function signInWithPassword(client: SessionClient, email: string, password: string) {
  const response = await fetch('/api/auth/login', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error: any = new Error(result.error || 'Correo o contraseña incorrectos.');
    error.code = response.status === 401 ? 'session/invalid-credential' : 'session/unknown';
    throw error;
  }
  const user = userFrom(result.user)!;
  client.currentUser = user;
  cacheUser(result.user);
  notify(user);
  return { user };
}
export async function signOutSession(client?: SessionClient) {
  if (client?.__secondary) { client.currentUser = null; return; }
  try { await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch {}
  if (client) client.currentUser = null;
  cacheUser(null);
  try {
    localStorage.removeItem('activeCondoId');
    localStorage.removeItem('workingCondoId');
    localStorage.removeItem('efasUserId');
    localStorage.removeItem('userRole');
  } catch {}
  notify(null);
}
export function onSessionChanged(client: SessionClient, callback: (user: SessionUser | null) => void) {
  let stopped = false;
  let lastSessionKey: string | null | undefined;
  const listener: Listener = {
    client,
    callback: (user) => {
      if (stopped) return;
      // El usuario puede conservar el mismo UID y recibir otro rol o condominio.
      const key = user
        ? JSON.stringify([user.uid, user.email, user.role || null, user.condoId || null])
        : null;
      if (key !== lastSessionKey) {
        lastSessionKey = key;
        callback(user);
      }
    },
  };
  listeners.add(listener);
  const useCachedSession = () => {
    const user = cachedUser();
    if (user) {
      client.currentUser = user;
      listener.callback(user);
    } else if (lastSessionKey === undefined) {
      listener.callback(null);
    }
  };
  const check = async () => {
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        useCachedSession();
        return;
      }
      const response = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json().catch(() => ({}));
      if (response.status === 401 || response.status === 403) {
        cacheUser(null);
        client.currentUser = null;
        listener.callback(null);
        return;
      }
      // Un error temporal del servidor no invalida una sesión previamente autenticada.
      if (!response.ok) {
        useCachedSession();
        return;
      }
      const user = data.authenticated ? userFrom(data.user) : null;
      if (user) {
        cacheUser(data.user);
        client.currentUser = user;
        listener.callback(user);
      } else {
        cacheUser(null);
        client.currentUser = null;
        listener.callback(null);
      }
    } catch {
      // Mantener el acceso en caché ante fallos de red; el servidor revalidará al recuperarse.
      useCachedSession();
    }
  };
  void check();
  const timer = setInterval(() => {
    if (typeof navigator === 'undefined' || navigator.onLine) void check();
  }, 60000);
  return () => { stopped = true; listeners.delete(listener); clearInterval(timer); };
}
export async function createManagedUser(_client: SessionClient, email: string, password: string) {
  const response = await fetch('/api/admin/users', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'No se pudo crear el usuario.');
  return { user: userFrom(data.user || { userId: data.userId, email: data.email })! };
}
export async function updateUserProfile(_user: SessionUser, _profile: any) {}
export async function requestPasswordReset(_email: string): Promise<void> {
  throw new Error('El restablecimiento de contraseñas debe ser solicitado al administrador del condominio.');
}
export async function deleteManagedUser(_user: SessionUser) {
  throw new Error('La eliminación de cuentas debe realizarse desde el panel administrativo.');
}
export async function reauthenticateSession() {
  throw new Error('La reautenticación debe realizarse en el servidor.');
}
export const PasswordCredentialProvider = {
  credential: (email: string, password: string) => ({ email, password }),
};
