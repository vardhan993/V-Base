import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { auth, firebaseConfigured, logoutFirebase } from "./firebase";
import { api } from "./api";
import type { MeResponse } from "./types";

interface AuthContextValue {
  firebaseUser: User | null;
  me: MeResponse | null;
  loading: boolean;
  meError: string | null;
  refreshMe: () => Promise<MeResponse | null>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [meError, setMeError] = useState<string | null>(null);
  const mounted = useRef(true);

  const loadMe = useCallback(async (): Promise<MeResponse | null> => {
    try {
      const data = await api.get<MeResponse>("/me");
      if (mounted.current) {
        setMe(data);
        setMeError(null);
      }
      return data;
    } catch (err) {
      if (mounted.current) setMe(null);
      setMeError(err instanceof Error ? err.message : "Could not load your profile.");
      return null;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (!firebaseConfigured || !auth) {
      setLoading(false);
      return;
    }
    const unsub = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      if (user) {
        void loadMe().finally(() => {
          if (mounted.current) setLoading(false);
        });
      } else {
        // Clear all sensitive client state on sign-out / account switch.
        setMe(null);
        setMeError(null);
        setLoading(false);
      }
    });
    return () => {
      mounted.current = false;
      unsub();
    };
  }, [loadMe]);

  // Re-read the profile when the tab becomes visible again (token/permission changes).
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && auth?.currentUser) void loadMe();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [loadMe]);

  const refreshMe = useCallback(async () => loadMe(), [loadMe]);

  const logout = useCallback(async () => {
    await logoutFirebase();
    setMe(null);
    setFirebaseUser(null);
  }, []);

  const value = useMemo(
    () => ({ firebaseUser, me, loading, meError, refreshMe, logout }),
    [firebaseUser, me, loading, meError, refreshMe, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
