import React, { useEffect, useState } from "react";
import { useI18n } from "../shared/i18n";
import { isAuthenticated, getIdToken, signOut } from "../shared/auth";
import { api } from "../shared/api";
import { getStorage, setStorage, STORAGE_KEYS } from "../shared/storage";
import type { MeResponse } from "../shared/types";

const Card = ({ children }: { children: React.ReactNode }) => <div className="card p-3 mb-2">{children}</div>;

export default function App() {
  const { t } = useI18n();
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function loadMe() {
    try {
      const data = await api.get<MeResponse>("/me");
      setMe(data);
      await setStorage(STORAGE_KEYS.me, data);
    } catch (e: any) {
      setError(e?.message || "Failed to load profile");
    }
  }

  useEffect(() => {
    isAuthenticated().then((a) => {
      setAuthed(a);
      if (a) loadMe();
    });
  }, []);

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true); setError("");
    try {
      const { signInWithEmail } = await import("../shared/auth");
      await signInWithEmail(email, password);
      setAuthed(true);
      await loadMe();
    } catch (err: any) {
      setError(err?.message || "Sign in failed");
    } finally { setLoading(false); }
  }

  async function handleSignOut() {
    await signOut();
    setAuthed(false);
    setMe(null);
  }

  async function enableHere() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.url || !tab.id) return;
      const u = new URL(tab.url);
      const origin = `${u.protocol}//${u.host}/*`;
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (granted) {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
        alert("Floating capture enabled on this site.");
      } else {
        alert("Permission not granted.");
      }
    } catch (e: any) {
      alert(e?.message || "Failed");
    }
  }

  async function capture() {
    const res = await chrome.runtime.sendMessage({ type: "VBASE_CAPTURE_ACTIVE_TAB" });
    if (res?.ok) {
      await setStorage("vbase:lastCapture", res.data);
      chrome.windows.getCurrent((w) => { if (w?.id) chrome.sidePanel.open({ windowId: w.id }).catch(() => {}); });
      alert("Captured. Open side panel to review.");
    } else {
      alert(res?.error || "Capture failed");
    }
  }

  if (authed === null) return <div className="p-4 text-sm">{t("common.loading")}</div>;

  if (!authed) {
    return (
      <div className="p-4 w-[360px]">
        <h1 className="text-lg font-bold mb-3 bg-gradient-to-r from-cyan-400 to-indigo-400 bg-clip-text text-transparent">{t("app.name")}</h1>
        <form onSubmit={handleSignIn} className="space-y-2">
          <input className="input" type="email" placeholder={t("auth.email")} value={email} onChange={(e) => setEmail(e.target.value)} />
          <input className="input" type="password" placeholder={t("auth.password")} value={password} onChange={(e) => setPassword(e.target.value)} />
          {error && <div className="text-red-400 text-xs">{error}</div>}
          <button className="btn-primary w-full" disabled={loading}>{loading ? t("common.loading") : t("auth.signin")}</button>
        </form>
        <div className="mt-3 text-xs text-slate-400">Configure Firebase API key in Settings if needed.</div>
      </div>
    );
  }

  return (
    <div className="p-4 w-[360px]">
      <div className="flex items-center justify-between mb-3">
        <h1 className="text-base font-bold bg-gradient-to-r from-cyan-400 to-indigo-400 bg-clip-text text-transparent">{t("app.name")}</h1>
        <button className="text-xs text-slate-400 hover:text-white" onClick={handleSignOut}>{t("auth.signout")}</button>
      </div>
      {me && (
        <>
          <Card>
            <div className="text-xs text-slate-400">{t("account.org")}</div>
            <div className="font-semibold">{me.org?.name || "—"}</div>
            <div className="text-xs text-slate-400 mt-1">{t("account.role")}: {me.role || "—"}</div>
            <div className="text-xs text-slate-400">{t("account.plan")}: {me.org?.planId || "—"}</div>
            <div className="text-xs text-slate-400">{t("account.credits")}: {me.wallet?.balance ?? me.org?.creditBalance ?? "—"}</div>
          </Card>
          <button className="btn-primary w-full mb-2" onClick={capture}>{t("capture.capturePage")}</button>
          <button className="btn-ghost w-full mb-2 text-xs" onClick={enableHere}>Enable floating capture on this site</button>
          <button className="btn-ghost w-full" onClick={() => chrome.windows.getCurrent((w) => { if (w?.id) chrome.sidePanel.open({ windowId: w.id }).catch(() => {}); })}>Open side panel</button>
        </>
      )}
      {!me && <div className="text-sm">{t("common.loading")}</div>}
    </div>
  );
}