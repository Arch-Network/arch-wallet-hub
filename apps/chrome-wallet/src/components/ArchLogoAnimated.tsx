import ArchIcon from "./ArchIcon";

/**
 * Brand lockup for onboarding screens: the Arch mark over the "Arch Prime"
 * wordmark, rising into place once. Sits inside `.onboarding-logo`.
 */
export default function ArchLogoAnimated({ size = 56 }: { size?: number }) {
  return (
    <div className="arch-logo-animated">
      <ArchIcon size={size} color="var(--color-brand)" />
      <span className="onboarding-wordmark">Arch Prime</span>
    </div>
  );
}
