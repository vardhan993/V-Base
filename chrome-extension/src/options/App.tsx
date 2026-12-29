import React, { useEffect, useState } from "react";
import { useI18n } from "../shared/i18n";
import { getStorage, setStorage, STORAGE_KEYS } from "../shared/storage";

export default function App() {
  const { t, lang, setLang } = useI18n();
  const [apiBase, setApiBase] = useState("");
  const [firebaseKey, setFirebaseKey] = useState("");
  const [floating, setFloating] = useState(true);
  const [confirmCredits, setConfirmCredits] = useState(true);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    (async () => {
      setApiBase((await getStorage<string>(STORAGE_KEYS.apiBase)) || "");
      setFirebaseKey((await getStorage<string>(STORAGE_KEYS.firebaseApiKey)) || "");
      setFloating((await getStorage<boolean>(STORAGE_KEYS.floatingButton)) ?? true);
      setConfirmCredits((await getStorage<boolean>(STORAGE_KEYS.confirmCredits)) ?? true);
    })();
  }, []);

  async function save() {
    await setStorage(STORAGE_KEYS.apiBase, apiBase);
    await setStorage(STORAGE_KEYS.firebaseApiKey, firebaseKey);
    await setStorage(STORAGE_KEYS.floatingButton, floating);
    await setStorage(STORAGE_KEYS.confirmCredits, confirmCredits);
    setMsg("Saved.");
  }

  return (
    <div className="max-w-2xl mx-auto p-6 space-y-4">
      <h1 className="text-2xl font-bold bg-gradient-to-r from-cyan-400 to-indigo-400 bg-clip-text text-transparent">{t("app.name")} — Settings</h1>
      <div className="card p-4 space-y-3">
        <div>
          <label className="text-xs text-slate-400">{t("settings.apiBase")}</label>
          <input className="input" value={apiBase} onChange={(e) => setApiBase(e.target.value)} placeholder="https://v-base.chitralakeerthivardhan.workers.dev/api/v1" />
        </div>
        <div>
          <label className="text-xs text-slate-400">{t("settings.firebaseKey")}</label>
          <input className="input" value={firebaseKey} onChange={(e) => setFirebaseKey(e.target.value)} placeholder="AIza..." />
        </div>
        <div>
          <label className="text-xs text-slate-400">{t("settings.language")}</label>
          <select className="input" value={lang} onChange={(e) => setLang(e.target.value)}>
            {["en","hi","te","bn","mr","ta"].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={floating} onChange={(e) => setFloating(e.target.checked)} /> Floating capture button
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={confirmCredits} onChange={(e) => setConfirmCredits(e.target.checked)} /> Confirm before credit usage
        </label>
        <button className="btn-primary" onClick={save}>{t("settings.save")}</button>
        {msg && <div className="text-xs text-cyan-300">{msg}</div>}
      </div>
      <div className="card p-4 text-xs text-slate-400 space-y-1">
        <div>Privacy: The extension only sends prospect data you choose to V-Base. No browsing history is collected.</div>
        <div>V-Base dashboard: <a className="text-cyan-400" href="https://v-basedb.web.app" target="_blank">v-basedb.web.app</a></div>
      </div>
    </div>
  );
}