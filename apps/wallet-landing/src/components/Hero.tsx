import { useRef } from "react";
import {
  ARCH_PRIME_URL,
  CHROME_WEB_STORE_URL,
  GITHUB_RELEASES_URL,
  PRIMARY_INSTALL_LABEL,
  WALLET_VERSION,
} from "../config/links";
import { useScrollProgress } from "../motion/useScrollProgress";
import { ArchMark } from "./ArchMark";
import { ArrowUpRightIcon, ChromeIcon } from "./Icons";

export function Hero() {
  const sectionRef = useRef<HTMLElement | null>(null);
  useScrollProgress(sectionRef, { mode: "sticky", cssVar: "--p" });

  return (
    <section id="top" ref={sectionRef} className="hero-runway">
      <div className="hero-sticky">
        <div className="hero-temple-layer" aria-hidden="true">
          <img
            src="/images/roman-temple-hero.jpg"
            alt=""
            className="hero-temple-img"
            fetchPriority="high"
          />
        </div>
        <div className="hero-temple-scrim" aria-hidden="true" />
        <div className="hero-ambient" aria-hidden="true" />

        <div className="container hero-stage-layout">
          <div className="hero-copy-block">
            <div className="hero-eyebrow-lockup">
              <span className="hero-eyebrow-brand">Arch Prime</span>
              <span className="brand-token">WALLET</span>
              <span className="hero-eyebrow-ver">v{WALLET_VERSION}</span>
            </div>

            <h1 className="hero-headline">
              Prime brokerage,{" "}
              <span className="hero-headline-accent">self-custodied.</span>
            </h1>

            <p className="hero-lead">
              The Chrome extension for trading perps, funding BTC and aUSD, and
              signing securely on Arch Network.
            </p>

            <div className="hero-actions">
              <a
                href={CHROME_WEB_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-primary btn-lg"
              >
                <ChromeIcon size={18} />
                <span>{PRIMARY_INSTALL_LABEL}</span>
              </a>
              <a
                href={ARCH_PRIME_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary btn-lg"
              >
                <span>Open Arch Prime</span>
                <ArrowUpRightIcon size={16} />
              </a>
            </div>

            <p className="hero-subnote">
              Chrome, Brave, Arc, and Edge.{" "}
              <a
                href={GITHUB_RELEASES_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-link"
              >
                Download signed release on GitHub
              </a>
              .
            </p>
          </div>

          <div className="hero-visual-trio" aria-label="Arch Prime Wallet screens">
            <figure className="hero-side-frame hero-side-left" aria-hidden="true">
              <img
                src="/images/1-dashboard-dark.png"
                alt=""
                width={400}
                height={640}
                className="hero-screen-img"
              />
            </figure>

            <figure className="hero-focal-frame">
              <div className="browser-bezel-bar" aria-hidden="true">
                <div className="bezel-dots">
                  <span />
                  <span />
                  <span />
                </div>
                <div className="bezel-origin">
                  <ArchMark size={11} framed={false} />
                  <span>app.arch.network</span>
                </div>
                <div className="bezel-ext-chip">
                  <ArchMark size={11} framed={false} />
                </div>
              </div>
              <div className="hero-focal-viewport">
                <img
                  src="/images/2-prime-portfolio-dark.png"
                  alt="Arch Prime Wallet extension displaying live perps account equity, margin ratio, and open BTC-PERP and SOL-PERP positions"
                  width={400}
                  height={640}
                  className="hero-screen-img"
                  fetchPriority="high"
                />
              </div>
            </figure>

            <figure className="hero-side-frame hero-side-right" aria-hidden="true">
              <img
                src="/images/3-btc-deposit-dark.png"
                alt=""
                width={400}
                height={640}
                className="hero-screen-img"
              />
            </figure>
          </div>
        </div>
      </div>
    </section>
  );
}
