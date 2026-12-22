import { type ReactNode, useCallback, useState } from "react";
import { FundingError } from "../../prime/funding-types";
import { EmailSessionNeededError, ensureSigningSessionForAccount } from "../../session/ensure-signing-session";
import SessionBootstrapper from "../../session/SessionBootstrapper";
import type { WalletAccount } from "../../state/types";
import { withWalletWindowHeld } from "../../utils/wallet-autoclose";

/**
 * Runs a worker call that signs, opening the account's signing session
 * first and once more if the worker finds it gone. While `gate` is set an
 * email account is entering its code: show that instead of the page.
 */
export function useSigningSession(account: WalletAccount) {
  const [gate, setGate] = useState<ReactNode>(null);

  const open = useCallback(
    async (forceFresh: boolean) => {
      try {
        await ensureSigningSessionForAccount(account, { forceFresh });
      } catch (err) {
        if (!(err instanceof EmailSessionNeededError)) throw err;
        await new Promise<void>((resolve, reject) => {
          setGate(
            <SessionBootstrapper
              account={account}
              onReady={resolve}
              onCancel={() => reject(new FundingError("signing_failed"))}
            />,
          );
        }).finally(() => setGate(null));
      }
    },
    [account],
  );

  const withSession = useCallback(
    <T,>(call: () => Promise<T>): Promise<T> =>
      withWalletWindowHeld(async () => {
        await open(false);
        try {
          return await call();
        } catch (err) {
          if (!(err instanceof FundingError) || err.code !== "session_needed") throw err;
          await open(true);
          return call();
        }
      }),
    [open],
  );

  return { gate, withSession };
}
