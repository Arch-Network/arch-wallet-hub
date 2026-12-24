import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { NetworkId, WalletAccount } from "../state/types";
import { isTurnkeyAccount } from "../state/types";
import { getClient } from "../utils/sdk";
import { mintHubSessionWithRecovery } from "../session/hub-session-recovery";
import { CONFIRM_EXISTING, CONFIRM_UNFINISHED } from "../recovery/confirm-copy";

/** Prompt a signed-in user to confirm a recovery email that is not yet proved. */
export default function RecoveryEmailNotice({
  account,
  network,
}: {
  account: WalletAccount;
  network: NetworkId;
}) {
  const navigate = useNavigate();
  const [show, setShow] = useState(false);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!isTurnkeyAccount(account)) return;
    void (async () => {
      try {
        await mintHubSessionWithRecovery(account, network);
        const client = await getClient();
        const status = await client.getRecoveryEmailStatus();
        if (!cancelled) {
          setShow(status.needsConfirmation);
          setPending(Boolean(status.pendingEmailMasked));
        }
      } catch {
        if (!cancelled) setShow(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account, network]);

  if (!show) return null;
  return (
    <div className="warning-banner" role="status">
      {pending ? CONFIRM_UNFINISHED : CONFIRM_EXISTING}{" "}
      <button className="btn btn-link" type="button" onClick={() => navigate("/settings")}>
        Confirm email
      </button>
      {pending && (
        <button
          className="btn btn-link"
          type="button"
          onClick={() => {
            void (async () => {
              try {
                await mintHubSessionWithRecovery(account, network);
                const client = await getClient();
                const status = await client.cancelRecoveryEmailConfirm();
                setShow(status.needsConfirmation);
                setPending(Boolean(status.pendingEmailMasked));
              } catch {
                setShow(true);
              }
            })();
          }}
        >
          Keep current email
        </button>
      )}
    </div>
  );
}
