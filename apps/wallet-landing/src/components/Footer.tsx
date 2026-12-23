import {
  ARCH_PRIME_URL,
  CHROME_WALLET_SOURCE_URL,
  CHROME_WEB_STORE_URL,
  GITHUB_RELEASES_URL,
  GITHUB_REPO_URL,
  PRIVACY_POLICY_URL,
  SECURITY_DOC_URL,
  SITE_URL,
  WALLET_HUB_SDK_URL,
} from "../config/links";
import { ArchMark } from "./ArchMark";

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="container footer-grid">
        <div className="footer-brand">
          <a href="#top" className="brand-link" aria-label="Arch Wallet top">
            <ArchMark size={28} />
            <span className="brand-wordmark">
              <span className="brand-name">Arch Wallet</span>
            </span>
          </a>
          <p className="footer-tagline">
            Self-custodial Chrome extension built for Arch Prime and the Arch
            Network ecosystem.
          </p>
          <p className="footer-domain">{SITE_URL.replace("https://", "")}</p>
        </div>

        <div className="footer-col">
          <h3 className="footer-heading">Product</h3>
          <ul className="footer-list">
            <li>
              <a href={CHROME_WEB_STORE_URL} target="_blank" rel="noopener noreferrer">
                Chrome Web Store
              </a>
            </li>
            <li>
              <a href={ARCH_PRIME_URL} target="_blank" rel="noopener noreferrer">
                Arch Prime
              </a>
            </li>
            <li>
              <a href={GITHUB_RELEASES_URL} target="_blank" rel="noopener noreferrer">
                GitHub Releases
              </a>
            </li>
          </ul>
        </div>

        <div className="footer-col">
          <h3 className="footer-heading">Developers</h3>
          <ul className="footer-list">
            <li>
              <a href={CHROME_WALLET_SOURCE_URL} target="_blank" rel="noopener noreferrer">
                Extension Source
              </a>
            </li>
            <li>
              <a href={WALLET_HUB_SDK_URL} target="_blank" rel="noopener noreferrer">
                Wallet Hub SDK
              </a>
            </li>
            <li>
              <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer">
                Arch Wallet Hub
              </a>
            </li>
          </ul>
        </div>

        <div className="footer-col">
          <h3 className="footer-heading">Security &amp; Legal</h3>
          <ul className="footer-list">
            <li>
              <a href={SECURITY_DOC_URL} target="_blank" rel="noopener noreferrer">
                Security Policy
              </a>
            </li>
            <li>
              <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
                Privacy Policy
              </a>
            </li>
          </ul>
        </div>
      </div>

      <div className="container footer-bottom">
        <span>&copy; {new Date().getFullYear()} Arch Network. All rights reserved.</span>
        <span>Non-custodial software. Your keys stay yours.</span>
      </div>
    </footer>
  );
}
