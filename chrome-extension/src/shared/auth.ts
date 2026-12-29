import { getStorage, setStorage, removeStorage, setSession, getSession, removeSession, STORAGE_KEYS } from "./storage";
import { DEFAULT_API_BASE } from "./config";

export interface AuthUser {
  uid: string;
  email: string;
  displayName?: string;
  idToken: string;
  refreshToken: string;
  expiresIn: number;
}

async function getFirebaseApiKey(): Promise<string> {
  const k = await getStorage<string>(STORAGE_KEYS.firebaseApiKey);
  return k || "";
}

export async function getApiBase(): Promise<string> {
  const b = await getStorage<string>(STORAGE_KEYS.apiBase);
  return (b || DEFAULT_API_BASE).replace(/\/$/, "");
}

export async function signInWithEmail(email: string, password: string): Promise<AuthUser> {
  const key = await getFirebaseApiKey();
  if (!key) throw new Error("Firebase API key is not configured. Open Settings.");
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json as any)?.error?.message || "Sign in failed.");
  const u: AuthUser = {
    uid: (json as any).localId,
    email: (json as any).email,
    displayName: (json as any).displayName,
    idToken: (json as any).idToken,
    refreshToken: (json as any).refreshToken,
    expiresIn: Number((json as any).expiresIn || 3600),
  };
  await persistAuth(u);
  return u;
}

export async function registerWithEmail(email: string, password: string, name: string): Promise<AuthUser> {
  const key = await getFirebaseApiKey();
  if (!key) throw new Error("Firebase API key is not configured. Open Settings.");
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, displayName: name, returnSecureToken: true }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json as any)?.error?.message || "Registration failed.");
  const u: AuthUser = {
    uid: (json as any).localId,
    email: (json as any).email,
    displayName: name,
    idToken: (json as any).idToken,
    refreshToken: (json as any).refreshToken,
    expiresIn: Number((json as any).expiresIn || 3600),
  };
  // send verification email
  await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestType: "VERIFY_EMAIL", idToken: u.idToken }),
  }).catch(() => {});
  await persistAuth(u);
  return u;
}

async function persistAuth(u: AuthUser): Promise<void> {
  const expiry = Date.now() + u.expiresIn * 1000;
  await setSession(STORAGE_KEYS.idToken, u.idToken);
  await setSession(STORAGE_KEYS.refreshToken, u.refreshToken);
  await setSession(STORAGE_KEYS.tokenExpiry, expiry);
  await setStorage(STORAGE_KEYS.user, { uid: u.uid, email: u.email, name: u.displayName });
}

export async function refreshIdToken(): Promise<string | null> {
  const refreshToken = await getSession<string>(STORAGE_KEYS.refreshToken);
  if (!refreshToken) return null;
  const key = await getFirebaseApiKey();
  if (!key) return null;
  const res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(refreshToken)}`,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return null;
  const idToken = (json as any).id_token;
  const newRefresh = (json as any).refresh_token || refreshToken;
  const expiresIn = Number((json as any).expires_in || 3600);
  await setSession(STORAGE_KEYS.idToken, idToken);
  await setSession(STORAGE_KEYS.refreshToken, newRefresh);
  await setSession(STORAGE_KEYS.tokenExpiry, Date.now() + expiresIn * 1000);
  return idToken;
}

export async function getIdToken(): Promise<string | null> {
  const token = await getSession<string>(STORAGE_KEYS.idToken);
  const expiry = await getSession<number>(STORAGE_KEYS.tokenExpiry);
  if (token && expiry && Date.now() < expiry - 60000) return token;
  return refreshIdToken();
}

export async function signOut(): Promise<void> {
  await removeSession(STORAGE_KEYS.idToken);
  await removeSession(STORAGE_KEYS.refreshToken);
  await removeSession(STORAGE_KEYS.tokenExpiry);
  await removeStorage(STORAGE_KEYS.user);
  await removeStorage(STORAGE_KEYS.org);
  await removeStorage(STORAGE_KEYS.me);
}

export async function isAuthenticated(): Promise<boolean> {
  return !!(await getIdToken());
}