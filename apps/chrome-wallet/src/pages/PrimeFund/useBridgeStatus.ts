import { useCallback, useEffect, useState } from "react";
import { fundingErrorText } from "../../prime/funding-copy";

/** A status read, repeated by `reload`. A late answer can't replace a newer one. */
export function useBridgeStatus<T>(read: () => Promise<T>) {
  const [status, setStatus] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setError(null);
    read().then(
      (value) => current && setStatus(value),
      (err) => current && setError(fundingErrorText(err)),
    );
    return () => {
      current = false;
    };
  }, [read, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { status, error, reload };
}
