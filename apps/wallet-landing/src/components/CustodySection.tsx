import { useRef } from "react";
import { CUSTODY_ROWS } from "../data/content";
import { useScrollProgress } from "../motion/useScrollProgress";

export function CustodySection() {
  const sectionRef = useRef<HTMLElement | null>(null);
  useScrollProgress(sectionRef, { mode: "enter", cssVar: "--p" });

  return (
    <section id="custody" ref={sectionRef} className="editorial-section zoom-reveal">
      <div className="container">
        <div className="custody-layout">
          <div className="custody-lead-col">
            <p className="editorial-kicker">
              <span className="kicker-numeral">V</span>
              <span className="kicker-sep" aria-hidden="true">&middot;</span>
              <span>Self-Custody</span>
            </p>
            <h2 className="editorial-title">
              Your keys.
              <br />
              Your terms.
            </h2>
            <p className="editorial-lead">
              Start with a passkey in seconds or bring your own seed phrase or
              Bitcoin wallet. Every option keeps signing authority exclusively
              in your hands.
            </p>
          </div>

          <div className="editorial-ledger">
            {CUSTODY_ROWS.map((row) => (
              <article key={row.title} className="ledger-row">
                <div className="ledger-head">
                  <div className="ledger-title-group">
                    <span className="ledger-numeral" aria-hidden="true">
                      {row.numeral}
                    </span>
                    <h3 className="ledger-title">{row.title}</h3>
                  </div>
                  <span className="ledger-meta">{row.mechanism}</span>
                </div>
                <p className="ledger-desc">{row.description}</p>
              </article>
            ))}
          </div>
        </div>

        <div className="spec-strip" aria-label="Supported environments">
          <div className="spec-cell">
            <span className="spec-key">Workspace</span>
            <span className="spec-val">Toolbar popup or Chrome Side Panel</span>
          </div>
          <div className="spec-cell">
            <span className="spec-key">Networks</span>
            <span className="spec-val">Bitcoin &amp; Arch Mainnet, Testnet4</span>
          </div>
          <div className="spec-cell">
            <span className="spec-key">Assets</span>
            <span className="spec-val">BTC, aBTC, aUSD, ARCH, APL, Runes</span>
          </div>
        </div>
      </div>
    </section>
  );
}
