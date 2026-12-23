import {
  ARCH_PRIME_URL,
  GITHUB_REPO_URL,
  PRIVACY_POLICY_URL,
  SECURITY_DOC_URL,
} from "../config/links";
import { ArchPrimeStackedMark } from "./ArchMark";
import { ExternalLink } from "./ExternalLink";

export function Footer() {
  return (
    <footer className="container footer">
      <a href="#top" aria-label="Back to top">
        <ArchPrimeStackedMark height={34} />
      </a>
      <nav aria-label="Footer">
        <ExternalLink href={ARCH_PRIME_URL}>Arch Prime</ExternalLink>
        <ExternalLink href={GITHUB_REPO_URL}>GitHub</ExternalLink>
        <ExternalLink href={SECURITY_DOC_URL}>Security</ExternalLink>
        <ExternalLink href={PRIVACY_POLICY_URL}>Privacy</ExternalLink>
      </nav>
      <span>&copy; {new Date().getFullYear()} Arch Network</span>
    </footer>
  );
}
