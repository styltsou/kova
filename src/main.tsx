import React from "react";
import ReactDOM from "react-dom/client";
import App from "@/App";
import { AppErrorBoundary } from "@/app/AppErrorBoundary";
import { applyTheme } from "@/lib/theme";
import { preventPageZoom } from "@/lib/prevent-page-zoom";
import { useUIStore } from "@/stores/ui-store";
import "@/styles/theme.css";

applyTheme(useUIStore.getState().theme);
preventPageZoom();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>,
);
