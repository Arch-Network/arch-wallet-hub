import { useState } from "react";
import {
  ARCH_PRIME_URL,
  CHROME_WEB_STORE_URL,
  PRIMARY_INSTALL_LABEL,
} from "../config/links";
import { ArchMark } from "./ArchMark";
import { ArrowUpRightIcon, ChromeIcon, CloseIcon, MenuIcon } from "./Icons";

const NAV_LINKS = [
  { href: "#overview", label: "Overview" },
  { href: "#custody", label: "Custody" },
  { href: "#security", label: "Security" },
  { href: "#developers", label: "Developers" },
] as const;

export function Navbar() {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="site-header">
      <div className="container nav-inner">
        <a href="#top" className="brand-link" aria-label="Arch Prime Wallet home">
          <ArchMark size={28} />
          <span className="brand-lockup">
            <span className="brand-name">Arch Prime</span>
            <span className="brand-token">WALLET</span>
          </span>
        </a>

        <nav className="nav-links" aria-label="Primary">
          {NAV_LINKS.map((link) => (
            <a key={link.href} href={link.href} className="nav-link">
              {link.label}
            </a>
          ))}
        </nav>

        <div className="nav-actions">
          <a
            href={ARCH_PRIME_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="nav-prime-link"
          >
            <span>Open Arch Prime</span>
            <ArrowUpRightIcon size={14} />
          </a>
          <a
            href={CHROME_WEB_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-primary btn-sm nav-install-btn"
          >
            <ChromeIcon size={15} />
            <span>{PRIMARY_INSTALL_LABEL}</span>
          </a>
          <button
            type="button"
            className="mobile-menu-btn"
            aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={menuOpen}
            aria-controls="mobile-nav-drawer"
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            {menuOpen ? <CloseIcon size={19} /> : <MenuIcon size={19} />}
          </button>
        </div>
      </div>

      {menuOpen && (
        <div id="mobile-nav-drawer" className="mobile-drawer">
          <div className="container mobile-drawer-inner">
            <nav className="mobile-nav-list" aria-label="Mobile">
              {NAV_LINKS.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  className="mobile-nav-link"
                  onClick={() => setMenuOpen(false)}
                >
                  {link.label}
                </a>
              ))}
            </nav>
            <div className="mobile-drawer-actions">
              <a
                href={CHROME_WEB_STORE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-primary"
                onClick={() => setMenuOpen(false)}
              >
                <ChromeIcon size={17} />
                <span>{PRIMARY_INSTALL_LABEL}</span>
              </a>
              <a
                href={ARCH_PRIME_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-secondary"
                onClick={() => setMenuOpen(false)}
              >
                <span>Open Arch Prime</span>
                <ArrowUpRightIcon size={15} />
              </a>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
