import { PRIVACY_POLICY_URL, SECURITY_DOC_URL } from "../config/links";
import { SECURITY_GUARDRAILS } from "../data/content";
import { ArrowUpRightIcon, LockIcon, ShieldCheckIcon } from "./Icons";

export function SecuritySection() {
  return (
    <section id="security" className="section section-bordered">
      <div className="container security-grid">
        <div className="security-narrative">
          <span className="section-eyebrow">Security-First Signing</span>
          <h2 className="section-title">
            Built to stop phishing and opaque approvals before you sign
          </h2>
          <p className="section-lead">
            Every signature request passes through a dedicated approval window
            and service-worker policy gate. Arch Wallet validates the requesting
            origin offline, enforces your per-site spend caps, and makes blind
            signing unmistakable.
          </p>

          <div className="security-callout">
            <div className="security-callout-head">
              <ShieldCheckIcon size={18} />
              <span>Zero runtime blocklist tracking</span>
            </div>
            <p className="security-callout-body">
              Phishing and Punycode lookalike checks run locally inside the
              extension with no third-party URL lookups, keeping your browsing
              activity private while protecting against lookalike domains.
            </p>
          </div>

          <div className="security-links">
            <a
              href={SECURITY_DOC_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-secondary btn-sm"
            >
              <LockIcon size={15} />
              <span>Security Policy</span>
              <ArrowUpRightIcon size={14} />
            </a>
            <a
              href={PRIVACY_POLICY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-ghost"
            >
              <span>Privacy Policy</span>
              <ArrowUpRightIcon size={14} />
            </a>
          </div>
        </div>

        <div className="security-cards">
          {SECURITY_GUARDRAILS.map((item, idx) => (
            <article key={item.title} className="machined-card security-card">
              <div className="security-card-head">
                <span className="security-index">0{idx + 1}</span>
                <span className="security-tag">{item.tag}</span>
              </div>
              <h3 className="card-title">{item.title}</h3>
              <p className="card-body">{item.description}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
