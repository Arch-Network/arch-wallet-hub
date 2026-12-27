// Buffer shim MUST be first -- swap-engine deps reference Buffer at module init.
import "../../src/utils/buffer-polyfill";
import "reflect-metadata";
import React from "react";
import ReactDOM from "react-dom/client";
import AppErrorBoundary from "../../src/components/AppErrorBoundary";
import App from "./App";
import "../../src/styles/global.css";
import "../../src/styles/wallet.css";
import { applySystemThemeImmediately, bootstrapTheme } from "../../src/utils/theme";
import { APPROVAL_PORT, toolbarApproval } from "../../src/messaging/approval-surface";
import { isInToolbarPopup } from "../../src/utils/runtime-context";

// Standalone windows and tabs reuse popup.html; only the toolbar popup
// keeps the fixed 400x600 shell.
const toolbar = isInToolbarPopup();
if (!toolbar) document.documentElement.dataset.layout = "fluid";

// Paint the OS theme before first render (no flash for "system" users),
// then refine from the stored Light/Dark/System preference.
applySystemThemeImmediately();
void bootstrapTheme();

async function mount() {
  if (toolbar) {
    const pending = await toolbarApproval().catch(() => undefined);
    if (pending) {
      window.location.hash = `/approve/${pending.id}`;
      // Chrome can destroy the popup without dispatching pagehide. The
      // worker sees this port disconnect even on click-away dismissal.
      const port = chrome.runtime.connect({ name: APPROVAL_PORT + pending.id });
      const bound = await new Promise<boolean>((resolve) => {
        port.onMessage.addListener(() => resolve(true));
        port.onDisconnect.addListener(() => resolve(false));
      });
      if (!bound) {
        window.close();
        return;
      }
      const timer = window.setInterval(() => port.postMessage("active"), 20_000);
      port.onDisconnect.addListener(() => window.clearInterval(timer));
    }
  }
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <AppErrorBoundary><App /></AppErrorBoundary>
    </React.StrictMode>
  );
}

void mount();
