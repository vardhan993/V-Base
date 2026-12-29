export const STORAGE_KEYS = {
  apiBase: "vbase:apiBase",
  firebaseApiKey: "vbase:firebaseApiKey",
  firebaseProjectId: "vbase:firebaseProjectId",
  firebaseAuthDomain: "vbase:firebaseAuthDomain",
  lang: "vbase:lang",
  idToken: "vbase:idToken",
  refreshToken: "vbase:refreshToken",
  tokenExpiry: "vbase:tokenExpiry",
  user: "vbase:user",
  org: "vbase:org",
  me: "vbase:me",
  defaultList: "vbase:defaultList",
  defaultPipeline: "vbase:defaultPipeline",
  floatingButton: "vbase:floatingButton",
  confirmCredits: "vbase:confirmCredits",
  notifications: "vbase:notifications",
  defaultOwner: "vbase:defaultOwner",
} as const;

export async function getStorage<T = unknown>(key: string): Promise<T | null> {
  return new Promise((resolve) => {
    chrome.storage.local.get([key], (res) => resolve((res[key] as T) ?? null));
  });
}

export async function setStorage(key: string, value: unknown): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [key]: value }, () => resolve());
  });
}

export async function removeStorage(key: string): Promise<void> {
  return new Promise((resolve) => {
    chrome.storage.local.remove([key], () => resolve());
  });
}

export async function getSession<T = unknown>(key: string): Promise<T | null> {
  if (!chrome.storage.session) return getStorage<T>(key);
  return new Promise((resolve) => {
    chrome.storage.session.get([key], (res) => resolve((res[key] as T) ?? null));
  });
}

export async function setSession(key: string, value: unknown): Promise<void> {
  if (!chrome.storage.session) return setStorage(key, value);
  return new Promise((resolve) => {
    chrome.storage.session.set({ [key]: value }, () => resolve());
  });
}

export async function removeSession(key: string): Promise<void> {
  if (!chrome.storage.session) return removeStorage(key);
  return new Promise((resolve) => {
    chrome.storage.session.remove([key], () => resolve());
  });
}