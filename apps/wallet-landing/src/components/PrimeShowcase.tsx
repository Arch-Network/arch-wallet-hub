import { useState, type KeyboardEvent } from "react";
import { ARCH_PRIME_URL } from "../config/links";
import { WALLET_SCREENS } from "../data/content";
import { ArrowUpRightIcon, CheckIcon } from "./Icons";

export function PrimeShowcase() {
  const [activeIndex, setActiveIndex] = useState(0);
  const activeScreen = WALLET_SCREENS[activeIndex] ?? WALLET_SCREENS[0];

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      setActiveIndex((index + 1) % WALLET_SCREENS.length);
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      setActiveIndex((index - 1 + WALLET_SCREENS.length) % WALLET_SCREENS.length);
    }
  }

  return (
    <section id="prime" className="section section-bordered">
      <div className="container">
        <div className="section-header">
          <span className="section-eyebrow">Native Prime Brokerage</span>
          <h2 className="section-title">
            Designed around how you actually fund and monitor Arch Prime
          </h2>
          <p className="section-lead">
            Arch Network is a prime brokerage first. Arch Wallet brings your
            spot balances, perps margin health, and BTC or aUSD funding flows
            into one dark-mode interface calibrated for fast desk execution.
          </p>
        </div>

        <div className="showcase-layout">
          <div
            className="showcase-tabs"
            role="tablist"
            aria-label="Arch Wallet feature screens"
          >
            {WALLET_SCREENS.map((screen, index) => {
              const isSelected = index === activeIndex;
              return (
                <button
                  key={screen.id}
                  id={`showcase-tab-${screen.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={`showcase-panel-${screen.id}`}
                  tabIndex={isSelected ? 0 : -1}
                  className={`showcase-tab${isSelected ? " is-active" : ""}`}
                  onClick={() => setActiveIndex(index)}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                >
                  <span className="showcase-tab-eyebrow">{screen.eyebrow}</span>
                  <span className="showcase-tab-title">{screen.title}</span>
                  <span className="showcase-tab-desc">{screen.description}</span>
                </button>
              );
            })}
          </div>

          <div
            id={`showcase-panel-${activeScreen.id}`}
            role="tabpanel"
            aria-labelledby={`showcase-tab-${activeScreen.id}`}
            className="showcase-stage-card"
          >
            <div className="showcase-visual-col">
              <div className="showcase-device-bezel">
                <img
                  src={activeScreen.image}
                  alt={activeScreen.imageAlt}
                  width={400}
                  height={640}
                  className="showcase-screenshot"
                  loading="lazy"
                />
              </div>
            </div>

            <div className="showcase-details-col">
              <span className="showcase-detail-eyebrow">
                {activeScreen.eyebrow}
              </span>
              <h3 className="showcase-detail-title">{activeScreen.title}</h3>
              <p className="showcase-detail-body">{activeScreen.description}</p>

              <ul className="showcase-checklist">
                {activeScreen.highlights.map((item) => (
                  <li key={item} className="showcase-check-item">
                    <span className="check-badge" aria-hidden="true">
                      <CheckIcon size={13} />
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>

              <div className="showcase-panel-footer">
                <a
                  href={ARCH_PRIME_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-cta-link"
                >
                  <span>Open app.arch.network</span>
                  <ArrowUpRightIcon size={16} />
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
