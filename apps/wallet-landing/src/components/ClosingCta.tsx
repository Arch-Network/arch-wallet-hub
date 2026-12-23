import { useRef } from "react";
import {
  ARCH_PRIME_URL,
  CHROME_WEB_STORE_URL,
  GITHUB_RELEASES_URL,
  PRIMARY_INSTALL_LABEL,
} from "../config/links";
import { useScrollProgress } from "../motion/useScrollProgress";
import { ArchMark } from "./ArchMark";
import { ArrowUpRightIcon, ChromeIcon } from "./Icons";

export function ClosingCta() {
  const sectionRef = useRef<HTMLElement | null>(null);
  useScrollProgress(sectionRef, { mode: "enter", cssVar: "--p" });

  return (
    <section ref={sectionRef} className="closing-band">
      <div className="closing-glow" aria-hidden="true" />
      <div className="container closing-inner">
        <div className="closing-mark">
          <ArchMark size={52} />
        </div>
        <h2 className="closing-headline">
          Trade on Arch Prime.
          <br />
          Keep your keys.
        </h2>
        <div className="closing-actions">
          <a
            href={CHROME_WEB_STORE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-primary btn-lg"
          >
            <ChromeIcon size={18} />
            <span>{PRIMARY_INSTALL_LABEL}</span>
          </a>
          <a
            href={ARCH_PRIME_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-secondary btn-lg"
          >
            <span>Open Arch Prime</span>
            <ArrowUpRightIcon size={16} />
          </a>
        </div>
        <p className="closing-note">
          Open source on GitHub.{" "}
          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-link"
          >
            Inspect signed release archives
          </a>
          .
        </p>
      </div>
    </section>
  );
}
