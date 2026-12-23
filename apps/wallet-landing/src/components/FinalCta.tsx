import {
  ARCH_PRIME_URL,
  CHROME_WEB_STORE_URL,
  GITHUB_RELEASES_URL,
  PRIMARY_INSTALL_LABEL,
  WALLET_VERSION,
} from "../config/links";
import { ArchMark } from "./ArchMark";
import { ArrowUpRightIcon, ChromeIcon } from "./Icons";

export function FinalCta() {
  return (
    <section className="section final-cta-section">
      <div className="container">
        <div className="final-cta-card">
          <div className="final-cta-glow" aria-hidden="true" />
          <div className="final-cta-inner">
            <ArchMark size={46} />
            <h2 className="final-cta-title">
              Ready for self-custodial prime brokerage?
            </h2>
            <p className="final-cta-body">
              Install Arch Wallet v{WALLET_VERSION} in Chrome and connect
              directly to Arch Prime in under a minute.
            </p>
            <div className="final-cta-actions">
              <a
                href={CHROME_WEB_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-primary btn-lg"
              >
                <ChromeIcon size={19} />
                <span>{PRIMARY_INSTALL_LABEL}</span>
              </a>
              <a
                href={ARCH_PRIME_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary btn-lg"
              >
                <span>Open Arch Prime</span>
                <ArrowUpRightIcon size={17} />
              </a>
            </div>
            <p className="final-cta-meta">
              Also available as a{" "}
              <a
                href={GITHUB_RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-link"
              >
                signed GitHub release archive
              </a>{" "}
              for manual verification and unpacked installs.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
