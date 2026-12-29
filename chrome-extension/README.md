# V-Base Prospecting Companion (Chrome Extension)

Manifest V3 extension built with React + TypeScript + Vite.

## Local development

```bash
cd chrome-extension
npm install
npm run build
```

Load unpacked in Chrome: chrome://extensions -> Developer mode -> Load unpacked -> select `chrome-extension/dist`.

## Configuration

Open the extension options page and set:
- API base URL (default: https://v-base.chitralakeerthivardhan.workers.dev/api/v1)
- Firebase Web API key (from Firebase console)
- Language (en, hi, te, bn, mr, ta)

## Build

```bash
npm run type-check
npm run build
```

Output: `dist/`.

## Permissions

- storage, activeTab, scripting, sidePanel
- Optional: notifications, identity
- Optional host permissions: https://*/*, http://*/*

## Notes

- Uses existing V-Base Cloudflare Worker API; no direct Firestore access.
- Authentication via Firebase Auth REST (email/password). Google sign-in requires chrome.identity and is not enabled in this MVP.
- Capture extracts only visible page data and requires user action.
- All charges go through backend atomic transactions.