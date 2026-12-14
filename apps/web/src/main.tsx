import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "@/app";
import "@/index.css";

// Register the service worker for PWA installability.
//
// Stale service workers from older builds (which intercepted POST requests
// and broke mobile uploads) are unregistered here. Because an unregistered
// worker can still control the page until the next navigation, we force a
// one-time reload when we find a controller so the old worker is gone
// before any request is made.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      const hadController = !!navigator.serviceWorker.controller;
      await Promise.all(regs.map((r) => r.unregister()));
      if (hadController && !sessionStorage.getItem("vbase_sw_reloaded")) {
        sessionStorage.setItem("vbase_sw_reloaded", "1");
        window.location.reload();
        return;
      }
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
