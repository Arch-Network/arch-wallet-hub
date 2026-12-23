import { useRef, useState } from "react";
import {
  CHROME_WALLET_SOURCE_URL,
  WALLET_HUB_SDK_URL,
} from "../config/links";
import { DEVELOPER_CODE_SNIPPET, PROVIDER_SURFACES } from "../data/content";
import { useScrollProgress } from "../motion/useScrollProgress";
import { ArrowUpRightIcon, CheckIcon, CopyIcon } from "./Icons";

export function DevelopersSection() {
  const sectionRef = useRef<HTMLElement | null>(null);
  useScrollProgress(sectionRef, { mode: "enter", cssVar: "--p" });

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
    <section id="developers" ref={sectionRef} className="editorial-section zoom-reveal">
      <div className="container dev-layout">
        <div className="dev-left">
          <p className="editorial-kicker">
            <span className="kicker-numeral">VII</span>
            <span className="kicker-sep" aria-hidden="true">&middot;</span>
            <span>Developer API</span>
          </p>
          <h2 className="editorial-title">
            One provider for Bitcoin and Arch apps.
          </h2>
          <p className="editorial-lead">
            Injected directly into Chrome with typed accounts, decoded transfers,
            and raw 64-byte Schnorr signing for custom Arch programs.
          </p>

          <dl className="provider-list">
            {PROVIDER_SURFACES.map((surface) => (
              <div key={surface.symbol} className="provider-item">
                <dt className="provider-symbol">{surface.symbol}</dt>
                <dd className="provider-summary">{surface.summary}</dd>
              </div>
            ))}
          </dl>

          <div className="dev-link-row">
            <a
              href={CHROME_WALLET_SOURCE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="editorial-link"
            >
              <span>Inspect provider source</span>
              <ArrowUpRightIcon size={14} />
            </a>
            <a
              href={WALLET_HUB_SDK_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="editorial-link editorial-link-muted"
            >
              <span>Wallet Hub SDK</span>
              <ArrowUpRightIcon size={14} />
            </a>
          </div>
        </div>

        <div className="terminal-frame" aria-label="window.arch provider example">
          <div className="terminal-bar">
            <span className="terminal-filename">arch-provider.ts</span>
            <button
              type="button"
              className="copy-btn"
              onClick={handleCopy}
              aria-label="Copy code snippet"
            >
              {copied ? (
                <>
                  <CheckIcon size={13} />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <CopyIcon size={13} />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
          <pre className="terminal-code">
            <code>{DEVELOPER_CODE_SNIPPET}</code>
          </pre>
        </div>
      </div>
    </section>
  );
}
