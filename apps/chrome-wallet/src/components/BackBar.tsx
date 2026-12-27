import type { ReactNode } from "react";

/**
 * The title bar of every screen that isn't one of the tabs: a round back
 * button, the screen's name, and room for one trailing control. In the
 * popup it stands in for the wallet header, so it stays pinned to the top
 * of the scrolling content.
 */
interface BackBarProps {
  /** Click handler -- typically navigate(-1) / navigate to a route,
   *  or a state change (e.g. step back, close a detail pane). */
  onBack: () => void;
  /** Accessible name of the button. Defaults to "Back". */
  label?: string;
  /** The screen's name. */
  title?: string;
  /** Disable while a flow is mid-flight (e.g. signing). */
  disabled?: boolean;
  /** One control on the right, e.g. a refresh button. */
  trailing?: ReactNode;
}

export default function BackBar({ onBack, label = "Back", title, disabled, trailing }: BackBarProps) {
  return (
    <div className="back-bar">
      <button type="button" className="back-link" onClick={onBack} disabled={disabled} aria-label={label} title={label}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M19 12H5" />
          <path d="M11 18l-6-6 6-6" />
        </svg>
      </button>
      {title && <h2 className="page-title back-bar-title" title={title}>{title}</h2>}
      <div className="back-bar-trailing">{trailing}</div>
    </div>
  );
}
