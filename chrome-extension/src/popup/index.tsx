import React from "react";
import ReactDOM from "react-dom/client";
import "../shared/styles.css";
import { I18nProvider } from "../shared/i18n";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </React.StrictMode>
);