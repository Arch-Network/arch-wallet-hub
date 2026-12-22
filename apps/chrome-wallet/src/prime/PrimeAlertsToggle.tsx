import { useCallback, useEffect, useState } from "react";
import {
  readPrimeBadgeAlertsEnabled,
  writePrimeBadgeAlertsEnabled,
} from "./alerts-preference";
import { PRIME_REFRESH_BADGE_MESSAGE } from "./types";
import "./PrimeAlertsToggle.css";

/**
 * Settings section for opting out of Arch Prime margin health badge alerts.
 * Defaults to enabled; toggling immediately notifies the service worker to
 * clear or re-evaluate the toolbar badge.
 */
export default function PrimeAlertsToggle() {
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    void readPrimeBadgeAlertsEnabled().then(setEnabled);
  }, []);

  const handleToggle = useCallback(async () => {
    const next = !enabled;
    setEnabled(next);
    await writePrimeBadgeAlertsEnabled(next);
    try {
      await chrome.runtime.sendMessage({ type: PRIME_REFRESH_BADGE_MESSAGE });
    } catch {
      /* background storage listener will also reconcile */
    }
  }, [enabled]);

  return (
    <div className="section">
      <div className="section-title">Arch Prime</div>
      <div className="card">
        <div className="prime-alerts-row">
          <div>
            <div className="prime-alerts-title" id="prime-alerts-label">
              Margin health badge alerts
            </div>
            <div className="prime-alerts-desc">
              Show a warning badge on the extension icon when open perps positions approach
              maintenance margin. Cleared automatically when locked.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={enabled}
            aria-labelledby="prime-alerts-label"
            className="prime-switch"
            onClick={() => void handleToggle()}
            data-testid="prime-alerts-toggle"
          >
            <span className="prime-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
