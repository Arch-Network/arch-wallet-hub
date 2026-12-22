import type { CSSProperties } from "react";
import ErrorBanner from "./ErrorBanner";

/** A failed read, with a way to run it again. */
export default function LoadErrorBanner({
  message,
  onRetry,
  style,
}: {
  message: string;
  onRetry: () => void;
  style?: CSSProperties;
}) {
  return (
    <div style={{ marginBottom: 12, ...style }}>
      <ErrorBanner message={message} />
      <button type="button" className="btn btn-sm btn-secondary" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}
