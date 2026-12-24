import { useRef } from "react";
import {
  CHROME_WEB_STORE_URL,
  GITHUB_RELEASES_URL,
  PRIMARY_INSTALL_LABEL,
  WALLET_VERSION,
} from "../config/links";
import { useScrollProgress } from "../motion/useScrollProgress";
import { ExternalLink } from "./ExternalLink";

export function Install() {
  const ref = useRef<HTMLElement>(null);
  useScrollProgress(ref, { mode: "enter" });

  return (
    <section ref={ref} className="install">
      <div className="container install-grid reveal">
        <div>
          <h2>Get the wallet</h2>
          <ExternalLink href={CHROME_WEB_STORE_URL} className="button button-dark">
            {PRIMARY_INSTALL_LABEL}
          </ExternalLink>
        </div>
        <p>
          The current version is {WALLET_VERSION}. It runs as a toolbar popup or in Chrome's side
          panel, on Bitcoin and Arch mainnet, with Testnet4 for testing. If you'd rather not use the
          Web Store, <ExternalLink href={GITHUB_RELEASES_URL}>download the release from GitHub</ExternalLink>.
        </p>
      </div>
    </section>
  );
}
