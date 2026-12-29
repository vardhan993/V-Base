import React, { createContext, useContext, useEffect, useState } from "react";
import { getStorage, setStorage, STORAGE_KEYS } from "./storage";

type Dict = Record<string, string>;

const en: Dict = {
  "app.name": "V-Base Prospecting Companion",
  "auth.signin": "Sign in",
  "auth.signup": "Create account",
  "auth.email": "Email",
  "auth.password": "Password",
  "auth.name": "Full name",
  "auth.signout": "Sign out",
  "auth.notConfigured": "Firebase API key is not configured. Open Settings.",
  "nav.capture": "Capture",
  "nav.enrich": "Enrich",
  "nav.crm": "CRM",
  "nav.wallet": "Wallet",
  "nav.settings": "Settings",
  "nav.analytics": "Analytics",
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.loading": "Loading...",
  "common.error": "Something went wrong.",
  "common.retry": "Retry",
  "common.copy": "Copy",
  "common.copied": "Copied",
  "account.org": "Organisation",
  "account.role": "Role",
  "account.plan": "Plan",
  "account.credits": "Available credits",
  "capture.title": "Capture prospect",
  "capture.capturePage": "Capture this page",
  "capture.duplicate": "Duplicate detected",
  "capture.saveCrm": "Save to CRM",
  "capture.noData": "No prospect data found on this page.",
  "unlock.preview": "Unlock field",
  "unlock.cost": "Cost",
  "unlock.confirm": "Confirm unlock",
  "wallet.balance": "Balance",
  "wallet.used": "Used this month",
  "wallet.recent": "Recent transactions",
  "settings.apiBase": "API base URL",
  "settings.firebaseKey": "Firebase API key",
  "settings.language": "Language",
  "settings.save": "Save settings",
};

const hi: Dict = { ...en, "auth.signin": "साइन इन", "auth.signup": "खाता बनाएं", "common.save": "सहेजें", "common.cancel": "रद्द करें", "capture.title": "प्रॉस्पेक्ट कैप्चर", "capture.capturePage": "यह पृष्ठ कैप्चर करें" };
const te: Dict = { ...en, "auth.signin": "సైన్ ఇన్", "common.save": "సేవ్" };
const bn: Dict = { ...en, "auth.signin": "সাইন ইন", "common.save": "সংরক্ষণ" };
const mr: Dict = { ...en, "auth.signin": "साइन इन", "common.save": "जतन करा" };
const ta: Dict = { ...en, "auth.signin": "சைன் இன்", "common.save": "சேமி" };

const DICTS: Record<string, Dict> = { en, hi, te, bn, mr, ta };

interface Ctx { lang: string; setLang: (l: string) => void; t: (k: string) => string; }
const I18nContext = createContext<Ctx | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState("en");
  useEffect(() => { getStorage<string>(STORAGE_KEYS.lang).then((l) => { if (l) setLangState(l); }); }, []);
  const setLang = (l: string) => { setLangState(l); setStorage(STORAGE_KEYS.lang, l); };
  const t = (k: string) => (DICTS[lang] || en)[k] || en[k] || k;
  return <I18nContext.Provider value={{ lang, setLang, t }}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("I18nProvider missing");
  return ctx;
}