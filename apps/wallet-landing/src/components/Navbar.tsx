import { useState } from "react";
import { ARCH_PRIME_URL, CHROME_WEB_STORE_URL, PRIMARY_INSTALL_LABEL } from "../config/links";
import { ArchPrimeStackedMark } from "./ArchMark";
import { ExternalLink } from "./ExternalLink";
import { CloseIcon, MenuIcon } from "./Icons";

const LINKS = [
  { href: "#wallet", label: "Wallet" },
  { href: "#keys", label: "Keys" },
  { href: "#security", label: "Security" },
  { href: "#developers", label: "Developers" },
];

export function Navbar() {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <header className="header">
      <div className="container header-row">
        <a href="#top" className="logo" aria-label="Arch Prime Wallet home" onClick={close}>
          <ArchPrimeStackedMark height={36} />
        </a>
        <nav id="site-nav" className={open ? "nav is-open" : "nav"} aria-label="Primary">
          {LINKS.map((link) => (
            <a key={link.href} href={link.href} onClick={close}>
              {link.label}
            </a>
          ))}
          <ExternalLink href={ARCH_PRIME_URL} onClick={close}>
            Open Arch Prime
          </ExternalLink>
        </nav>
        <ExternalLink href={CHROME_WEB_STORE_URL} className="button button-light button-small">
          {PRIMARY_INSTALL_LABEL}
        </ExternalLink>
        <button
          type="button"
          className="menu-button"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          aria-controls="site-nav"
          onClick={() => setOpen(!open)}
        >
          {open ? <CloseIcon size={20} /> : <MenuIcon size={20} />}
        </button>
      </div>
    </header>
  );
}
