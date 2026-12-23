import { useState } from "react";
import {
  CHROME_WALLET_SOURCE_URL,
  WALLET_HUB_SDK_URL,
} from "../config/links";
import { DEVELOPER_CODE_SNIPPET, DEVELOPER_FEATURES } from "../data/content";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "./Icons";

export function DevelopersSection() {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(DEVELOPER_CODE_SNIPPET);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section id="developers" className="section section-bordered">
      <div className="container dev-grid">
        <div className="dev-copy">
          <span className="section-eyebrow">Developer Provider API</span>
          <h2 className="section-title">
            Ship Arch Network apps with a clean, typed provider
          </h2>
          <p className="section-lead">
            Arch Wallet injects <code>window.arch</code> and{" "}
            <code>window.bitcoinArch</code> (plus Wallet Standard registration)
            into every page, giving dapps direct access to account state,
            verified transfers, and 64-byte Schnorr signing for custom Arch
            programs.
          </p>

          <dl className="dev-feature-list">
            {DEVELOPER_FEATURES.map((item) => (
              <div key={item.method} className="dev-feature-row">
                <dt className="dev-method">{item.method}</dt>
                <dd className="dev-detail">{item.detail}</dd>
              </div>
            ))}
          </dl>

          <div className="dev-actions">
            <a
              href={CHROME_WALLET_SOURCE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-secondary btn-sm"
            >
              <span>Inspect Provider Source</span>
              <ArrowUpRightIcon size={15} />
            </a>
            <a
              href={WALLET_HUB_SDK_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-ghost"
            >
              <span>Wallet Hub SDK</span>
              <ArrowUpRightIcon size={15} />
            </a>
          </div>
        </div>

        <div className="code-panel" aria-label="Arch Wallet provider code example">
          <div className="code-panel-header">
            <div className="code-panel-title">
              <span className="code-lang-dot" aria-hidden="true" />
              <span>connect-arch-wallet.ts</span>
            </div>
            <button
              type="button"
              className="copy-btn"
              onClick={handleCopy}
              aria-label="Copy code snippet"
            >
              {copied ? (
                <>
                  <CheckIcon size={14} />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <CopyIcon size={14} />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
          <pre className="code-pre">
            <code>{DEVELOPER_CODE_SNIPPET}</code>
          </pre>
        </div>
      </div>
    </section>
  );
}
