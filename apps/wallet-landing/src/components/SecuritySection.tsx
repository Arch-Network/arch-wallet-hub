import { useRef } from "react";
import { PRIVACY_POLICY_URL, SECURITY_DOC_URL } from "../config/links";
import { SECURITY_RULES } from "../data/content";
import { useScrollProgress } from "../motion/useScrollProgress";
import { ArchMark } from "./ArchMark";
import { ArrowUpRightIcon } from "./Icons";

export function SecuritySection() {
  const sectionRef = useRef<HTMLElement | null>(null);
  useScrollProgress(sectionRef, { mode: "enter", cssVar: "--enter" });
  useScrollProgress(sectionRef, { mode: "through", cssVar: "--through" });

  return (
    <section id="security" ref={sectionRef} className="editorial-section security-band">
      <div className="container">
        <div className="security-header">
          <p className="editorial-kicker">
            <span className="kicker-numeral">VI</span>
            <span className="kicker-sep" aria-hidden="true">&middot;</span>
            <span>Signing Architecture</span>
          </p>
          <h2 className="editorial-title security-headline">
            Every signature inspected before it leaves Chrome.
          </h2>
        </div>

        <div className="security-split">
          <div className="security-visual-col">
            <figure className="sentinel-portrait-card">
              <img
                src="/images/roman-sentinel-marble.jpg"
                alt="Classical travertine marble Roman guardian holding a vermilion Arch key emblem against midnight slate"
                width={768}
                height={1024}
                className="sentinel-portrait-img"
                loading="lazy"
              />
              <div className="sentinel-portrait-scrim" aria-hidden="true" />
              <div className="sentinel-card-top" aria-hidden="true">
                <span className="sentinel-card-numeral">VI</span>
                <ArchMark size={15} framed={false} />
              </div>
              <figcaption className="sentinel-card-caption">
                <span className="sentinel-card-title">Sentinel</span>
                <span className="sentinel-card-sub">
                  Keys never leave your signer
                </span>
              </figcaption>
            </figure>

            <div className="security-doc-links">
              <a
                href={SECURITY_DOC_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="editorial-link"
              >
                <span>Security Policy</span>
                <ArrowUpRightIcon size={14} />
              </a>
              <a
                href={PRIVACY_POLICY_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="editorial-link editorial-link-muted"
              >
                <span>Privacy Policy</span>
                <ArrowUpRightIcon size={14} />
              </a>
            </div>
          </div>

          <div className="security-right-col">
            <div className="approve-mockup" aria-label="Signing approval checks preview">
              <div className="approve-mock-top">
                <div className="approve-mock-brand">
                  <ArchMark size={18} />
                  <span>Approve Request</span>
                </div>
                <span className="approve-mock-origin">app.arch.network</span>
              </div>

              <div className="approve-mock-action">
                <span className="approve-mock-kicker">Verified Action</span>
                <div className="approve-mock-amount">0.0500 BTC</div>
                <div className="approve-mock-sub">Deposit BTC to Arch Prime Main (aBTC)</div>
              </div>

              <div className="approve-mock-checks">
                <div className="approve-check-row">
                  <span className="approve-check-key">Origin check</span>
                  <span className="approve-check-pass">Verified host (offline)</span>
                </div>
                <div className="approve-check-row">
                  <span className="approve-check-key">Daily spend cap</span>
                  <span className="approve-check-val">Within site limit</span>
                </div>
                <div className="approve-check-row">
                  <span className="approve-check-key">Payload decode</span>
                  <span className="approve-check-val">PSBT inputs &amp; fee verified</span>
                </div>
                <div className="approve-check-row">
                  <span className="approve-check-key">Blind signing</span>
                  <span className="approve-check-val">Guarded on third-party origins</span>
                </div>
              </div>
            </div>

            <div className="editorial-ledger security-ledger">
              {SECURITY_RULES.map((rule) => (
                <article key={rule.title} className="ledger-row">
                  <div className="ledger-head">
                    <div className="ledger-title-group">
                      <span className="ledger-numeral" aria-hidden="true">
                        {rule.numeral}
                      </span>
                      <h3 className="ledger-title">{rule.title}</h3>
                    </div>
                    <span className="ledger-meta">{rule.label}</span>
                  </div>
                  <p className="ledger-desc">{rule.detail}</p>
                </article>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
