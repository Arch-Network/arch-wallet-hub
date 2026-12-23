import { useRef } from "react";
import { ARCH_PRIME_URL, CHROME_WEB_STORE_URL, PRIMARY_INSTALL_LABEL } from "../config/links";
import { useScrollProgress } from "../motion/useScrollProgress";
import { ExternalLink } from "./ExternalLink";

export function Hero() {
  const ref = useRef<HTMLElement>(null);
  useScrollProgress(ref, { mode: "sticky" });

  return (
    <section id="top" ref={ref} className="hero">
      <div className="hero-stage">
        <img src="/images/temple.jpg" alt="" className="hero-photo" fetchPriority="high" />
        <div className="container hero-grid">
          <div className="hero-copy">
            <h1>Prime brokerage, self-custodied.</h1>
            <p className="hero-lead">
              Arch Prime Wallet is a browser extension. Use it to fund your Arch Prime account,
              watch your positions, and approve what gets signed. You keep the keys.
            </p>
            <div className="button-row">
              <ExternalLink href={CHROME_WEB_STORE_URL} className="button button-light">
                {PRIMARY_INSTALL_LABEL}
              </ExternalLink>
              <ExternalLink href={ARCH_PRIME_URL} className="button button-outline">
                Open Arch Prime
              </ExternalLink>
            </div>
            <p className="hero-note">Free. Works in Chrome, Brave, Arc and Edge.</p>
          </div>
          <img
            src="/images/prime-account.png"
            alt="The wallet showing an Arch Prime account with $14,820.50 equity and open BTC and SOL perp positions"
            width={400}
            height={640}
            className="screen hero-screen"
          />
        </div>
      </div>
    </section>
  );
}
