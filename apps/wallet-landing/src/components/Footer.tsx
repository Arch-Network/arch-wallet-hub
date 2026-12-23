import {
  ARCH_PRIME_URL,
  CHROME_WALLET_SOURCE_URL,
  CHROME_WEB_STORE_URL,
  GITHUB_RELEASES_URL,
  GITHUB_REPO_URL,
  PRIVACY_POLICY_URL,
  SECURITY_DOC_URL,
  WALLET_HUB_SDK_URL,
} from "../config/links";
import { ArchMark } from "./ArchMark";
import { ChromeIcon, GitHubIcon } from "./Icons";

export function Footer() {
  return (
    <footer className="site-footer">
      <div className="container footer-top">
        <div className="footer-brand">
          <a href="#top" className="brand-link" aria-label="Arch Prime Wallet top">
            <ArchMark size={26} />
            <span className="brand-lockup">
              <span className="brand-name">Arch Prime</span>
              <span className="brand-token">WALLET</span>
            </span>
          </a>
          <p className="footer-note">
            Self-custodial Chrome extension for Arch Prime.
          </p>
        </div>

        <div className="footer-columns">
          <div className="footer-col">
            <h3 className="footer-heading">Extension</h3>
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
                  Signed Releases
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
                  GitHub Repository
                </a>
              </li>
            </ul>
          </div>

          <div className="footer-col">
            <h3 className="footer-heading">Trust</h3>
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
      </div>

      <div className="container footer-bottom">
        <span>&copy; {new Date().getFullYear()} Arch Network</span>
        <div className="footer-icon-links" aria-label="Quick links">
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="footer-icon-link"
            aria-label="GitHub"
            title="GitHub"
          >
            <GitHubIcon size={17} />
          </a>
          <a
            href={CHROME_WEB_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="footer-icon-link"
            aria-label="Chrome Web Store"
            title="Chrome Web Store"
          >
            <ChromeIcon size={17} />
          </a>
          <a
            href={ARCH_PRIME_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="footer-icon-link"
            aria-label="Arch Prime"
            title="Arch Prime"
          >
            <ArchMark size={16} framed={false} color="currentColor" />
          </a>
        </div>
      </div>
    </footer>
  );
}
