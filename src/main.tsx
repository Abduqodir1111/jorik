import { createRoot } from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./ErrorBoundary";
import { registerPushWorker } from "./useWebPush";
void registerPushWorker()?.catch(() => {});
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  try {
    const last = Number(sessionStorage.getItem("jorik:preload-reloaded") || "0");
    if (Date.now() - last > 30_000) {
      sessionStorage.setItem("jorik:preload-reloaded", String(Date.now()));
      window.location.reload();
    }
  } catch {
    window.location.reload();
  }
});
import "./style.css";
import "./operator.css";
import { OperatorProvider } from "./OperatorContext";
createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <OperatorProvider>
      <App />
    </OperatorProvider>
  </ErrorBoundary>,
);

import "./orders.css";

import "./unified.css";

import "./order-form.css";

import "./chat-workspace.css";
import "./typography.css";

import "./photo-messages.css";
import "./pwa-ios.css";
