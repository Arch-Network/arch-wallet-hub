import { useRef } from "react";
import { PRIVACY_POLICY_URL, SECURITY_DOC_URL } from "../config/links";
import { SIGNING_CHECKS } from "../data/content";
import { useScrollProgress } from "../motion/useScrollProgress";
import { ExternalLink } from "./ExternalLink";

export function Signing() {
  const ref = useRef<HTMLElement>(null);
  useScrollProgress(ref, { mode: "enter" });
  useScrollProgress(ref, { mode: "through", cssVar: "--through" });

  return (
    <section id="security" ref={ref} className="section">
      <div className="container signing">
        <div className="statue-column">
          <div className="statue">
            <img
              src="/images/statue.jpg"
              alt="Marble statue of a Roman holding an orange tablet with the Arch mark"
              width={864}
              height={1152}
              loading="lazy"
            />
          </div>
        </div>
        <div>
          <h2 className="reveal">Before you sign, the wallet reads the request</h2>
          <div className="approvals">
            <figure>
              <img
                src="/images/approve-transfer.png"
                alt="Approval screen for a site asking to send 0.25 ARCH, showing the recipient, network fee and resulting balance"
                width={400}
                height={640}
                className="screen"
                loading="lazy"
              />
              <figcaption>A transfer it can read</figcaption>
            </figure>
            <figure>
              <img
                src="/images/approve-blind-sign.png"
                alt="Approval screen with a red blind signing warning and a disabled Sign anyway button"
                width={400}
                height={640}
                className="screen"
                loading="lazy"
              />
              <figcaption>One it can't</figcaption>
            </figure>
          </div>
          <div className="checks">
            {SIGNING_CHECKS.map((check) => (
              <div key={check.title}>
                <h3>{check.title}</h3>
                <p>{check.body}</p>
              </div>
            ))}
          </div>
          <p className="text-links">
            <ExternalLink href={SECURITY_DOC_URL}>Security policy</ExternalLink>
            <ExternalLink href={PRIVACY_POLICY_URL}>Privacy policy</ExternalLink>
          </p>
        </div>
      </div>
    </section>
  );
}
