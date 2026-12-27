/** Plain wording for recovery email confirmation. */

export const CONFIRM_TITLE = "Confirm your recovery email";

export const CONFIRM_INTRO =
  "We'll send a 6-digit code to this address. Recovery and email sign-in use it only after you enter that code.";

export const CONFIRM_EXISTING =
  "Confirm this recovery email so it stays available if you lose this device.";

export const CONFIRM_LATER = "Confirm later";

export const CONFIRM_CHANGE = "Use a different email";

export const CONFIRM_RESEND = "Resend code";

export const CONFIRM_UNFINISHED =
  "This email change is unfinished. Confirm again to finish the remaining wallets.";

export const CONFIRM_TOKEN_EXPIRED =
  "This confirmation expired. Request a new code to finish updating the remaining wallets.";

export function confirmCodeHint(emailMasked: string | null | undefined): string {
  return emailMasked
    ? `Enter the 6-digit code sent to ${emailMasked}.`
    : "Enter the 6-digit code from the email.";
}

export function confirmErrorMessage(status: number | null, fallback: string): string {
  if (status === 401) return "That code is wrong or has expired. Try again or resend a new code.";
  if (status === 410) return "That code has expired. Resend a new code.";
  if (status === 429) return "Too many tries. Wait a moment, then resend a code.";
  return fallback;
}

export function isSixDigitCode(value: string): boolean {
  return /^\d{6}$/.test(value.trim());
}
