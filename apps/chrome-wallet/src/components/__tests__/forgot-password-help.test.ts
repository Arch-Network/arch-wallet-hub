import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import ForgotPasswordHelp from "../ForgotPasswordHelp";

function text(canRecoverViaEmail: boolean, hasSeedWallet: boolean | null): string {
  return renderToStaticMarkup(
    createElement(StaticRouter, { location: "/" }, createElement(ForgotPasswordHelp, { canRecoverViaEmail, hasSeedWallet })),
  )
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");
}

const DELETES_ONLY_COPY = "permanently deletes the only copy unless you backed it up";

describe("ForgotPasswordHelp", () => {
  it("seed only: warns that removing the extension destroys the phrase, with no email or external-wallet advice", () => {
    const shown = text(false, true);
    expect(shown).toContain(`Removing the extension ${DELETES_ONLY_COPY}`);
    expect(shown).not.toMatch(/stay safe|external wallet|email/i);
  });

  it("seed and passkey/email: offers email recovery and says what it costs the seed wallet", () => {
    const shown = text(true, true);
    expect(shown).toContain("recovery email you set during onboarding");
    expect(shown).toContain(`Recovering by email, or removing the extension, ${DELETES_ONLY_COPY}`);
  });

  it("passkey/email only: unchanged, no seed warning", () => {
    const shown = text(true, false);
    expect(shown).toContain("We'll send you a one-time code");
    expect(shown).not.toContain("recovery phrase");
  });

  it("external only: says the wallets stay safe in the source wallet", () => {
    const shown = text(false, false);
    expect(shown).toContain("stay safe in the external wallet itself");
    expect(shown).not.toContain("recovery phrase");
  });

  it("not recorded yet: still warns, conditionally, before any advice to remove the extension", () => {
    const shown = text(false, null);
    expect(shown).toContain("If you made a wallet here with a recovery phrase");
    expect(shown.indexOf(DELETES_ONLY_COPY)).toBeLessThan(shown.indexOf("Reset Arch Wallet from"));
    expect(shown).toContain("If you only ever linked Xverse or UniSat here");
    expect(shown).not.toMatch(/stay safe/i);
  });

  it.each([[true, true], [true, false], [false, true], [false, false], [false, null]] as const)(
    "has no em dash (%s, %s)",
    (email, seed) => expect(text(email, seed)).not.toContain("—"),
  );
});
