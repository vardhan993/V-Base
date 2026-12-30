import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { AuthProvider } from "./lib/auth";
import { LanguageProvider } from "./lib/i18n";
import { CurrencyProvider } from "./lib/currency";
import { Toaster } from "./lib/toast";
import { App } from "./app/App";
import "./index.css";

// Premium AI dark theme is the default. Light theme is opt-in and persisted.
try {
  const saved = localStorage.getItem("vbase:theme");
  document.documentElement.className = saved === "light" ? "theme-light" : "theme-dark";
} catch {
  document.documentElement.className = "theme-dark";
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <LanguageProvider>
        <CurrencyProvider>
          <AuthProvider>
            <App />
            <Toaster />
          </AuthProvider>
        </CurrencyProvider>
      </LanguageProvider>
    </BrowserRouter>
  </StrictMode>
);
