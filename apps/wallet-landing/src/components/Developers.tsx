import { useRef, useState } from "react";
import { CHROME_WALLET_SOURCE_URL, WALLET_HUB_SDK_URL } from "../config/links";
import { CODE_SAMPLE } from "../data/content";
import { useScrollProgress } from "../motion/useScrollProgress";
import { ExternalLink } from "./ExternalLink";

export function Developers() {
  const ref = useRef<HTMLElement>(null);
  useScrollProgress(ref, { mode: "enter" });

  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(CODE_SAMPLE);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section id="developers" ref={ref} className="section section-raised">
      <div className="container developers reveal">
        <div>
          <h2>Building on Arch?</h2>
          <p>
            The extension adds <code>window.arch</code> to the page. Through it you can connect an
            account, read balances, request ARCH and APL transfers, and get 64-byte Schnorr
            signatures that work with <code>@arch-network/arch-sdk</code>.
          </p>
          <p>
            For Bitcoin there's <code>window.bitcoinArch</code>, which signs PSBTs and registers
            with Wallet Standard.
          </p>
          <p className="text-links">
            <ExternalLink href={CHROME_WALLET_SOURCE_URL}>Extension source</ExternalLink>
            <ExternalLink href={WALLET_HUB_SDK_URL}>Wallet Hub SDK</ExternalLink>
          </p>
        </div>
        <div className="code">
          <button type="button" onClick={copy}>
            <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
          </button>
          <pre tabIndex={0} aria-label="Example using window.arch">
            <code>{CODE_SAMPLE}</code>
          </pre>
        </div>
      </div>
    </section>
  );
}
