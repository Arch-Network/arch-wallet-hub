import type { ReactNode } from "react";
import { ARCH_PRIME_APP_URL } from "../../prime/types";

/** For what the wallet can't yet build and check for itself. */
export default function DeepLinkCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="card prime-fund-step" data-testid="prime-fund-deep-link">
      <h2 className="prime-fund-card-title">{title}</h2>
      {children}
      <a className="prime-external-cta" href={ARCH_PRIME_APP_URL} target="_blank" rel="noopener noreferrer">
        Continue on app.arch.network
      </a>
    </div>
  );
}
