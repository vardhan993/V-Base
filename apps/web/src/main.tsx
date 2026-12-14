import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "@/app";
import "@/index.css";

// Register the service worker for PWA installability. Failures are ignored so
// the app still works when the browser blocks service workers.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
