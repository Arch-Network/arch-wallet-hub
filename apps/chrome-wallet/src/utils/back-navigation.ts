import { useCallback } from "react";
import { useNavigate } from "react-router-dom";

/**
 * Whether this page was reached by navigating inside the wallet, so
 * going back returns to it. React Router's history stores the entry's
 * position as `idx`; 0 (or nothing) means the page was opened directly.
 */
export function hasInAppHistory(historyState: unknown): boolean {
  const idx = (historyState as { idx?: unknown } | null | undefined)?.idx;
  return typeof idx === "number" && idx > 0;
}

/** Back to the previous page, or to `fallback` when there is none. */
export function useBackOr(fallback: string): () => void {
  const navigate = useNavigate();
  return useCallback(() => {
    if (hasInAppHistory(typeof window === "undefined" ? null : window.history.state)) navigate(-1);
    else navigate(fallback);
  }, [navigate, fallback]);
}
