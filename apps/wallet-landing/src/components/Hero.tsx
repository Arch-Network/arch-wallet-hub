import { useState } from "react";
import {
  ARCH_PRIME_URL,
  CHROME_WEB_STORE_URL,
  GITHUB_RELEASES_URL,
  PRIMARY_INSTALL_LABEL,
  WALLET_VERSION,
} from "../config/links";
import { WALLET_SCREENS } from "../data/content";
import { ArchMark } from "./ArchMark";
import {
  ArrowUpRightIcon,
  ChromeIcon,
  CodeIcon,
  KeyIcon,
  ShieldCheckIcon,
} from "./Icons";

export function Hero() {
  const [heroScreenIndex, setHeroScreenIndex] = useState(1);
  const currentScreen = WALLET_SCREENS[heroScreenIndex] ?? WALLET_SCREENS[0];

  return (
    <section id="top" className="hero-section">
      <div className="hero-backdrop" aria-hidden="true" />
      <div className="container hero-grid">
        <div className="hero-copy">
          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="release-pill"
          >
            <span className="status-dot" aria-hidden="true" />
            <span>Arch Wallet v{WALLET_VERSION}</span>
            <span className="release-pill-sep" aria-hidden="true">/</span>
            <span className="release-pill-muted">Chrome Extension</span>
          </a>

          <h1 className="hero-title">
            The self-custodial wallet built for{" "}
            <span className="hero-title-accent">Arch Prime.</span>
          </h1>

          <p className="hero-subtitle">
            Fund BTC and aUSD collateral, track live perps margin health, swap
            assets, and sign transactions on Arch Network from one fast Chrome
            extension. Institutional prime brokerage execution without handing
            over custody of your keys.
          </p>

          <div className="hero-cta-row">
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
              <span>Launch Arch Prime</span>
              <ArrowUpRightIcon size={17} />
            </a>
          </div>

          <p className="hero-secondary-note">
            Works on Chrome, Brave, Arc, and Edge. Prefer manual install?{" "}
            <a
              href={GITHUB_RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-link"
            >
              Download signed build on GitHub
            </a>
            .
          </p>

          <div className="hero-trust-grid" aria-label="Core guarantees">
            <div className="trust-item">
              <span className="trust-icon">
                <KeyIcon size={16} />
              </span>
              <div>
                <div className="trust-label">Self-custodial keys</div>
                <div className="trust-detail">Passkey, email, or local seed</div>
              </div>
            </div>
            <div className="trust-item">
              <span className="trust-icon">
                <ShieldCheckIcon size={16} />
              </span>
              <div>
                <div className="trust-label">Protected signing</div>
                <div className="trust-detail">Origin checks & spend caps</div>
              </div>
            </div>
            <div className="trust-item">
              <span className="trust-icon">
                <CodeIcon size={16} />
              </span>
              <div>
                <div className="trust-label">Open source</div>
                <div className="trust-detail">Inspectable on GitHub</div>
              </div>
            </div>
          </div>
        </div>

        <div className="hero-stage">
          <div className="extension-frame">
            <div className="extension-chrome-bar" aria-hidden="true">
              <div className="chrome-bar-left">
                <span className="chrome-dot" />
                <span className="chrome-dot" />
                <span className="chrome-dot" />
              </div>
              <div className="chrome-bar-pill">
                <ArchMark size={13} framed={false} />
                <span>app.arch.network</span>
              </div>
              <div className="chrome-bar-right">
                <span className="chrome-ext-active" title="Arch Wallet pinned">
                  <ArchMark size={12} framed={false} />
                </span>
              </div>
            </div>

            <div className="extension-viewport">
              <img
                src={currentScreen.image}
                alt={currentScreen.imageAlt}
                width={400}
                height={640}
                className="extension-screenshot"
                fetchPriority="high"
              />
            </div>
          </div>

          <div
            className="hero-screen-switcher"
            role="tablist"
            aria-label="Preview Arch Wallet screens"
          >
            {WALLET_SCREENS.map((screen, index) => {
              const active = index === heroScreenIndex;
              return (
                <button
                  key={screen.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`hero-switch-btn${active ? " is-active" : ""}`}
                  onClick={() => setHeroScreenIndex(index)}
                >
                  {screen.tabLabel}
                </button>
              );
            })}
          </div>
          <p className="hero-stage-caption">{currentScreen.caption}</p>
        </div>
      </div>
    </section>
  );
}
