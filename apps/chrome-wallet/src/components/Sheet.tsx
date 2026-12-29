import { useEffect, useRef, type ReactNode } from "react";

/**
 * A panel that rises from the bottom edge over the current screen. The
 * native dialog brings the focus trap, Escape, and the inert background.
 */
export default function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-label={label}
      onClose={onClose}
      // The dialog has no padding, so only the backdrop has the dialog itself as target.
      onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
    >
      <div className="sheet-body">
        <button type="button" className="sheet-close" onClick={() => ref.current?.close()} aria-label="Close">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        {children}
      </div>
    </dialog>
  );
}
