import { Type } from "@sinclair/typebox";

// How long Turnkey honours the login key a sign-in registers. The key signs
// any activity for the wallet with no prompt, so a client that asks for
// nothing gets an hour. A web client that keeps the key non-extractable may
// ask for up to thirty days.
const DEFAULT_SESSION_TTL_SECONDS = 60 * 60;
const MIN_SESSION_TTL_SECONDS = 60;
const MAX_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export const SessionTtlSeconds = Type.Optional(
  Type.Integer({ minimum: MIN_SESSION_TTL_SECONDS, maximum: MAX_SESSION_TTL_SECONDS })
);

export function sessionTtlSeconds(requested: number | undefined): number {
  return requested ?? DEFAULT_SESSION_TTL_SECONDS;
}
