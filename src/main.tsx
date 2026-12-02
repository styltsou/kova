import React from "react";
import ReactDOM from "react-dom/client";
import App from "@/App";
import { applyTheme } from "@/lib/theme";
import { useUIStore } from "@/stores/ui-store";
import "@/styles/theme.css";

applyTheme(useUIStore.getState().theme);

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
