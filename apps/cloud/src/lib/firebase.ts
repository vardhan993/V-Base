import { initializeApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  type Auth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as fbSignOut,
  sendEmailVerification,
  sendPasswordResetEmail,
  updateProfile,
} from "firebase/auth";

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

export const firebaseConfigured = Boolean(config.apiKey && config.projectId && config.authDomain);

let app: FirebaseApp | null = null;
let authInstance: Auth | null = null;

if (firebaseConfigured) {
  app = initializeApp(config);
  authInstance = getAuth(app);
}

export const auth = authInstance;

export const googleProvider = firebaseConfigured ? new GoogleAuthProvider() : null;
if (googleProvider) googleProvider.setCustomParameters({ prompt: "select_account" });

export async function registerWithEmail(email: string, password: string, name: string): Promise<void> {
  if (!auth) throw new Error("Firebase is not configured.");
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  await updateProfile(cred.user, { displayName: name });
  await sendEmailVerification(cred.user);
}

export async function loginWithEmail(email: string, password: string): Promise<void> {
  if (!auth) throw new Error("Firebase is not configured.");
  await signInWithEmailAndPassword(auth, email, password);
}

export async function loginWithGoogle(): Promise<void> {
  if (!auth || !googleProvider) throw new Error("Firebase is not configured.");
  await signInWithPopup(auth, googleProvider);
}

export async function logoutFirebase(): Promise<void> {
  if (auth) await fbSignOut(auth);
}

export async function resendVerification(): Promise<void> {
  if (auth?.currentUser) await sendEmailVerification(auth.currentUser);
}

export async function sendReset(email: string): Promise<void> {
  if (!auth) throw new Error("Firebase is not configured.");
  await sendPasswordResetEmail(auth, email);
}

export async function reloadUser(): Promise<boolean> {
  if (!auth?.currentUser) return false;
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return Boolean(auth.currentUser.emailVerified);
}
