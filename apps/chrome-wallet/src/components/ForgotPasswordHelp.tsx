import type { CSSProperties } from "react";
import RecoverViaEmailCta from "./RecoverViaEmailCta";

interface ForgotPasswordHelpProps {
  /** The keystore holds a passkey or email wallet. */
  canRecoverViaEmail: boolean;
  /** The keystore holds a recovery-phrase wallet; null when that isn't known. */
  hasSeedWallet: boolean | null;
}

const headingStyle: CSSProperties = { fontSize: 12, color: "var(--text-secondary)", margin: "0 0 8px" };
const mutedStyle: CSSProperties = { fontSize: 11, color: "var(--text-muted)", margin: 0, lineHeight: 1.5 };

/**
 * A seed wallet's phrase exists only inside the locked keystore, so
 * removing the extension or replacing the keystore destroys it.
 */
function SeedPhraseWarning({ known, viaEmail }: { known: boolean; viaEmail: boolean }) {
  return (
    <div className="warning-banner" role="note" style={{ display: "block", textAlign: "left", marginTop: 12 }}>
      <p style={{ margin: "0 0 8px" }}>
        {known
          ? "Your recovery phrase is stored only in this extension."
          : "If you made a wallet here with a recovery phrase, the phrase is stored only in this extension."}{" "}
        Arch can't reset your password or send you the phrase.
      </p>
      <p style={{ margin: "0 0 8px" }}>
        <strong>
          {viaEmail ? "Recovering by email, or removing the extension," : "Removing the extension"} permanently deletes the
          only copy unless you backed it up.
        </strong>
      </p>
      <p style={{ margin: 0 }}>
        If you have the phrase written down, you can remove and reinstall Arch Wallet, then import it. If you don't, keep
        the extension installed and keep trying your password.
      </p>
    </div>
  );
}

/** The Unlock screen's way back in, which depends on what the locked keystore holds. */
export default function ForgotPasswordHelp({ canRecoverViaEmail, hasSeedWallet }: ForgotPasswordHelpProps) {
  const seedWarning = hasSeedWallet !== false && (
    <SeedPhraseWarning known={hasSeedWallet === true} viaEmail={canRecoverViaEmail} />
  );

  if (canRecoverViaEmail) {
    return (
      <>
        <p style={headingStyle}>Forgot your password?</p>
        {/* Cold entry: we don't know which wallet the user is trying to
            recover yet, so no externalUserId pin. The Recover screen will
            pick by email. */}
        <RecoverViaEmailCta
          pinToActiveAccount={false}
          title="Forgot your password? Recover with the email you set during onboarding."
        />
        <p style={{ ...mutedStyle, fontSize: 10, marginTop: 8 }}>
          Requires the recovery email you set during onboarding. We'll send you a one-time code.
        </p>
        {seedWarning}
      </>
    );
  }

  if (hasSeedWallet) {
    return (
      <>
        <p style={headingStyle}>Forgot your password?</p>
        {seedWarning}
      </>
    );
  }

  // Linked external wallets have no Hub-side recovery: their keys live in
  // Xverse / UniSat, so the honest path is a local reset and re-link.
  const resetAndRelink = (
    <>
      Reset Arch Wallet from <em>chrome://extensions → Remove</em> and re-link from onboarding to regain access on this
      device.
    </>
  );
  if (hasSeedWallet === null) {
    return (
      <>
        <p style={headingStyle}>Forgot your password?</p>
        {seedWarning}
        <p style={{ ...mutedStyle, marginTop: 12 }}>
          If you only ever linked Xverse or UniSat here, those wallets and their funds don't depend on this extension.{" "}
          {resetAndRelink}
        </p>
      </>
    );
  }
  return (
    <p style={mutedStyle}>
      Forgot your password? Linked external wallets (Xverse / UniSat) can't be recovered from here. Those wallets and
      their funds stay safe in the external wallet itself. {resetAndRelink}
    </p>
  );
}
