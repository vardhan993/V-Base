import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "@/app";
import "@/index.css";

// Register the service worker for PWA installability. Clear any stale
// registrations first so an old worker cannot intercept requests.
// Failures are ignored so the app still works when the browser blocks
// service workers.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    } catch {
      /* ignore */
    }
    try {
      await navigator.serviceWorker.register("/sw.js");
    } catch (err) {
      console.warn("Service worker registration failed:", err);
    }
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
