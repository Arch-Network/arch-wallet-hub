import { useRef } from "react";
import {
  ARCH_PRIME_URL,
  CHROME_WEB_STORE_URL,
  GITHUB_RELEASES_URL,
  PRIMARY_INSTALL_LABEL,
} from "../config/links";
import { CLOSING_STEPS } from "../data/content";
import { useScrollProgress } from "../motion/useScrollProgress";
import { ArrowUpRightIcon, ChromeIcon } from "./Icons";

export function ClosingCta() {
  const sectionRef = useRef<HTMLElement | null>(null);
  useScrollProgress(sectionRef, { mode: "enter", cssVar: "--p" });

  return (
    <section ref={sectionRef} className="terracotta-band">
      <div className="container terracotta-inner">
        <div className="terracotta-top">
          <div className="terracotta-heading-col">
            <p className="terracotta-kicker">How It Works</p>
            <h2 className="terracotta-headline">Install, fund, trade.</h2>
          </div>

          <div className="terracotta-actions">
            <a
              href={CHROME_WEB_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-terracotta-primary btn-lg"
            >
              <ChromeIcon size={18} />
              <span>{PRIMARY_INSTALL_LABEL}</span>
            </a>
            <a
              href={ARCH_PRIME_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-terracotta-secondary btn-lg"
            >
              <span>Open Arch Prime</span>
              <ArrowUpRightIcon size={16} />
            </a>
          </div>
        </div>

        <ol className="terracotta-steps">
          {CLOSING_STEPS.map((step) => (
            <li key={step.number} className="terracotta-step">
              <span className="terracotta-step-num">{step.number}</span>
              <h3 className="terracotta-step-title">{step.title}</h3>
              <p className="terracotta-step-detail">{step.detail}</p>
            </li>
          ))}
        </ol>

        <div className="terracotta-foot">
          <span>Self-custodial Chrome extension built for Arch Prime.</span>
          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="terracotta-inline-link"
          >
            Inspect signed release archives on GitHub
          </a>
        </div>
      </div>
    </section>
  );
}
