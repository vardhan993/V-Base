export const DEFAULT_API_BASE = "https://v-base.chitralakeerthivardhan.workers.dev/api/v1";

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyDummyReplaceMe",
  authDomain: "v-basedb.firebaseapp.com",
  projectId: "v-basedb",
  appId: "1:000000000000:web:0000000000000000",
};

export const SUPPORTED_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "hi", label: "हिन्दी" },
  { code: "te", label: "తెలుగు" },
  { code: "bn", label: "বাংলা" },
  { code: "mr", label: "मराठी" },
  { code: "ta", label: "தமிழ்" },
] as const;

export type LangCode = (typeof SUPPORTED_LANGUAGES)[number]["code"];