import { CAPABILITIES, ONBOARDING_METHODS } from "../data/content";

export function Capabilities() {
  return (
    <section id="features" className="section section-bordered">
      <div className="container">
        <div className="section-header">
          <span className="section-eyebrow">Onboarding &amp; Custody</span>
          <h2 className="section-title">
            Start in seconds with the custody model you prefer
          </h2>
          <p className="section-lead">
            Whether you prefer frictionless passkey sign-in via Turnkey, a local
            encrypted recovery phrase, or linking an existing Bitcoin wallet,
            your keys remain strictly under your control.
          </p>
        </div>

        <div className="card-grid-3">
          {ONBOARDING_METHODS.map((method) => (
            <article key={method.title} className="machined-card">
              <span className="card-pill">{method.badge}</span>
              <h3 className="card-title">{method.title}</h3>
              <p className="card-body">{method.description}</p>
              <p className="card-footnote">{method.custodyNote}</p>
            </article>
          ))}
        </div>

        <div className="capabilities-divider" aria-hidden="true" />

        <div className="card-grid-3">
          {CAPABILITIES.map((cap) => (
            <article key={cap.title} className="machined-card capability-card">
              <div className="capability-top">
                <span className="capability-eyebrow">{cap.eyebrow}</span>
                <span className="capability-metric">{cap.metrics}</span>
              </div>
              <h3 className="card-title">{cap.title}</h3>
              <p className="card-body">{cap.description}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
