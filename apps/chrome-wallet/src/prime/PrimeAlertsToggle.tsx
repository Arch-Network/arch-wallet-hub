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
    <div className="settings-group">
      <div className="settings-control">
        <div className="prime-alerts-row">
          <div>
            <div className="prime-alerts-title" id="prime-alerts-label">
              Arch Prime margin alerts
            </div>
            <div className="prime-alerts-desc">
              A badge on the toolbar icon when a position nears its maintenance margin.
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
