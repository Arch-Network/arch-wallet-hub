/**
 * Send-inscription flow.
 *
 * URL: /send-inscription/:inscriptionId
 *
 * Two-step UI:
 *   Step 1 (Form)    -- recipient address; live-validated
 *   Step 2 (Confirm) -- read-only summary of postage, fee, change;
 *                       "Sign & Send" button
 * Plus terminal states:
 *   Sent  -- success screen with txid + explorer link
 *   Error -- inline banner; user stays on form
 *
 * Visual design mirrors SendRune.tsx / Send.tsx one-for-one
 * (`send-form-shell`, `page-header`, `back-link`, `asset-summary-chip`,
 * `form-field`, `review-card`, `send-success`, `btn`).
 *
 * Unlike runes there is no amount input: an inscription is a single
 * indivisible asset. The whole inscribed output is moved to the
 * recipient and the fee is paid from plain BTC (see
 * utils/inscription-psbt.ts). Signing path is identical to a plain
 * BTC send (no OP_RETURN), so both external wallets and Turnkey use
 * their standard PSBT signer.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useWallet } from "../../hooks/useWallet";
import { signerForAccount } from "../../signers/Signer";
import {
  getIndexer,
  isIndexerNotFoundError,
  type BtcInscriptionSummary,
  type IndexerClient,
} from "../../utils/indexer";
import {
  buildUnsignedInscriptionPsbt,
  type BuildInscriptionPsbtResult,
} from "../../utils/inscription-psbt";
import { finalizeSignedPsbt } from "../../utils/btc-psbt";
import { isExternalAccount, isLocalAccount, type WalletAccount } from "../../state/types";
import { identityAddress } from "../../state/account-addresses";
import {
  btcAddressReady,
  checkBtcAddress,
  INVALID_BTC_ADDRESS_MESSAGE,
  normalizeBtcAddress,
} from "../../utils/btc-address";
import { getExternalWalletAdapter } from "../../wallets/external-wallets";
import { signerInfo } from "../../wallets/capabilities";
import { EmailSessionNeededError, requireSignInSession } from "../../session/ensure-signing-session";
import SessionBootstrapper from "../../session/SessionBootstrapper";
import { reopenForExternalSigning } from "../../utils/runtime-context";
import { broadcastOrReconcile } from "../../utils/btc-broadcast";
import { buildExplorerUrl, notifyTxBroadcast } from "../../utils/notifications";
import { formatBtcAmount } from "../../utils/format";
import BackBar from "../../components/BackBar";
import { InscriptionThumb } from "../../components/InscriptionThumb";
import {
  clearSendForm,
  loadSendForm,
  saveSendForm,
} from "../../state/send-form-session";
import ErrorBanner from "../../components/ErrorBanner";
import WatchOnlyNotice from "../SendRune/WatchOnlyNotice";
import {
  describeBroadcastError,
  describeLoadError,
  describePrepareError,
  describeSignError,
} from "../SendRune/send-errors";

type Step = "form" | "confirm" | "sent";

function inscriptionTitle(insc: BtcInscriptionSummary): string {
  if (typeof insc.number === "number") return `Inscription #${insc.number}`;
  return `${insc.id.slice(0, 10)}\u2026${insc.id.slice(-8)}`;
}

export default function SendInscription() {
  const { inscriptionId: idParam } = useParams<{ inscriptionId: string }>();
  const navigate = useNavigate();
  const { state, activeAccount } = useWallet();

  const inscriptionId = decodeURIComponent(idParam ?? "");
  // Watch-only accounts can see the form but never sign; the notice
  // says why and the Review / Sign buttons stay disabled.
  const canSign = activeAccount ? signerInfo(activeAccount).canSign : false;

  const [indexer, setIndexer] = useState<IndexerClient | null>(null);
  const [summary, setSummary] = useState<BtcInscriptionSummary | null>(null);
  const [loadError, setLoadError] = useState<string>("");
  // Only a failed read is worth retrying; "not found" is an answer.
  const [loadRetryable, setLoadRetryable] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [step, setStep] = useState<Step>("form");
  const [recipient, setRecipient] = useState<string>("");
  const [preparing, setPreparing] = useState(false);
  const [prepared, setPrepared] = useState<BuildInscriptionPsbtResult | null>(null);
  const [signing, setSigning] = useState(false);
  const [signStatus, setSignStatus] = useState<string>("");
  const [error, setError] = useState<string>("");
  // An email or Google wallet whose signing session ended signs in here, then signs.
  const [gateAccount, setGateAccount] = useState<WalletAccount | null>(null);
  const [sentTxid, setSentTxid] = useState<string>("");
  // Set synchronously on click so a double-click can't start a second
  // prepare or sign before React re-renders the disabled button.
  const busyRef = useRef(false);

  // A prepared PSBT belongs to the account + network it was built for.
  // Switching either drops back to the form so the review screen never
  // shows (or signs) the previous account's transaction.
  const flowKey = `${activeAccount?.id ?? ""}|${state.network}`;
  const flowKeyRef = useRef(flowKey);
  const flowSeqRef = useRef(0);
  useEffect(() => {
    if (flowKeyRef.current === flowKey) return;
    flowKeyRef.current = flowKey;
    flowSeqRef.current += 1;
    busyRef.current = false;
    setPreparing(false);
    setSigning(false);
    setSignStatus("");
    setStep("form");
    setPrepared(null);
    setError("");
    setSentTxid("");
    setGateAccount(null);
  }, [flowKey]);

  // ── Load the inscription metadata ──────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setSummary(null);
    setLoadError("");
    setLoadRetryable(false);
    if (!inscriptionId) return;
    (async () => {
      try {
        const ix = await getIndexer();
        if (cancelled) return;
        setIndexer(ix);
        const s = await ix.getBtcInscription(inscriptionId);
        if (cancelled) return;
        setSummary(s);
      } catch (e: unknown) {
        if (cancelled) return;
        const notFound = isIndexerNotFoundError(e);
        setLoadError(
          notFound
            ? "This inscription could not be found."
            : describeLoadError(e, "this inscription")
        );
        setLoadRetryable(!notFound);
      }
    })();
    return () => {
      cancelled = true;
    };
    // Keyed on inscriptionId and network because getIndexer() is network-scoped;
    // the account-switch reset above handles the form and review.
  }, [inscriptionId, state.network, reloadKey]);

  // ── Form-state persistence (chrome.storage.session) ───────────
  const formRestoredRef = useRef(false);
  useEffect(() => {
    if (formRestoredRef.current) return;
    if (!activeAccount || !inscriptionId) return;
    formRestoredRef.current = true;
    (async () => {
      const ck = await loadSendForm({
        kind: "inscription",
        accountId: activeAccount.id,
        network: state.network,
        inscriptionId,
      });
      if (!ck || ck.form.kind !== "inscription") return;
      setRecipient(normalizeBtcAddress(ck.form.recipient));
    })();
  }, [activeAccount?.id, inscriptionId, state.network]);

  useEffect(() => {
    if (!activeAccount || !inscriptionId) return;
    if (step !== "form") return;
    if (!recipient) return;
    void saveSendForm({
      form: { kind: "inscription", inscriptionId, recipient },
      accountId: activeAccount.id,
      network: state.network,
    });
  }, [step, recipient, activeAccount?.id, inscriptionId, state.network]);

  useEffect(() => {
    if (step === "sent") {
      void clearSendForm();
    }
  }, [step]);

  // ── Form validation ────────────────────────────────────────────
  const recipientCheck = checkBtcAddress(recipient, state.network);
  const canContinue = canSign && !!summary && recipientCheck.ok;

  // ── Step transitions ───────────────────────────────────────────
  const handleContinue = useCallback(async () => {
    if (!activeAccount || !summary || !canSign) return;
    if (busyRef.current) return;
    // Inscription sends spend from the Taproot identity address on this network.
    const fromAddress = identityAddress(activeAccount, state.network);
    if (!fromAddress) {
      setError("This account has no Bitcoin address on this network. Switch networks to send from it.");
      return;
    }
    if (!recipientCheck.ok) {
      setError(
        recipientCheck.reason === "wrong-network"
          ? `This address is for ${state.network === "mainnet" ? "Testnet" : "Mainnet"}.`
          : INVALID_BTC_ADDRESS_MESSAGE,
      );
      return;
    }
    busyRef.current = true;
    const startedSeq = flowSeqRef.current;
    setPreparing(true);
    setError("");
    try {
      const ix = await getIndexer();
      const result = await buildUnsignedInscriptionPsbt({
        indexer: ix,
        fromAddress,
        toAddress: recipientCheck.address,
        inscriptionId,
        satpoint: summary.satpoint,
      });
      if (flowSeqRef.current !== startedSeq) return;
      setPrepared(result);
      setStep("confirm");
    } catch (err: any) {
      if (flowSeqRef.current !== startedSeq) return;
      const msg =
        err?.code === "INSCRIPTION_NOT_FOUND"
          ? "This inscription isn't on a UTXO held by this wallet anymore. Refresh your collectibles."
          : err?.code === "INSUFFICIENT_BTC_FOR_INSCRIPTION_SEND"
          ? "Not enough plain BTC to cover the network fee. Send some BTC to this address first."
          : describePrepareError(err);
      setError(msg);
    } finally {
      if (flowSeqRef.current === startedSeq) {
        busyRef.current = false;
        setPreparing(false);
      }
    }
  }, [activeAccount, state.network, summary, recipientCheck, inscriptionId, canSign]);

  const handleSign = useCallback(async () => {
    if (!activeAccount || !prepared || !canSign) return;
    if (busyRef.current) return;
    busyRef.current = true;
    const startedSeq = flowSeqRef.current;
    let stage: "sign" | "broadcast" = "sign";
    try {
      if (
        isExternalAccount(activeAccount) &&
        (await reopenForExternalSigning(`/send-inscription/${encodeURIComponent(inscriptionId)}`))
      ) {
        return;
      }
      setSigning(true);
      setError("");
      setSignStatus("Signing transaction\u2026");
      let signedPsbtBase64: string;
      if (isExternalAccount(activeAccount)) {
        const adapter = getExternalWalletAdapter(activeAccount.externalProvider);
        setSignStatus(`Waiting for ${adapter.label} to sign\u2026`);
        const signed = await adapter.signBtcPsbt({
          address: activeAccount.btcAddress,
          psbtBase64: prepared.psbt.toBase64(),
          network: state.network,
          inputIndexes: Array.from({ length: prepared.inputCount }, (_, i) => i),
        });
        signedPsbtBase64 = signed.signedPsbtBase64;
      } else {
        if (!isLocalAccount(activeAccount) && !activeAccount.organizationId) {
          throw new Error("Missing organization ID for this wallet");
        }
        await requireSignInSession(activeAccount);
        const { signedPsbtHex } = await signerForAccount(activeAccount).signPsbt({
          psbtHex: prepared.psbt.toHex(),
        });
        signedPsbtBase64 = hexToBase64(signedPsbtHex);
      }

      setSignStatus("Broadcasting transaction\u2026");
      const rawTxHex = finalizeSignedPsbt(signedPsbtBase64, prepared.network);
      stage = "broadcast";
      const ix = await getIndexer();
      const txid = await broadcastOrReconcile(ix, rawTxHex);
      void notifyTxBroadcast({
        title: "Inscription sent",
        message: `${summary ? inscriptionTitle(summary) : "Inscription"} broadcast`,
        explorerUrl: buildExplorerUrl({ kind: "btc", txid, network: state.network }),
      });
      if (flowSeqRef.current !== startedSeq) return;
      setSentTxid(txid);
      setStep("sent");
    } catch (err: unknown) {
      if (flowSeqRef.current !== startedSeq) return;
      if (err instanceof EmailSessionNeededError) {
        setGateAccount(err.account);
        return;
      }
      setError(stage === "broadcast" ? describeBroadcastError(err) : describeSignError(err));
    } finally {
      if (flowSeqRef.current === startedSeq) {
        busyRef.current = false;
        setSigning(false);
        setSignStatus("");
      }
    }
  }, [activeAccount, prepared, summary, state.network, inscriptionId, canSign]);

  // ── Derived UI values ──────────────────────────────────────────
  const networkPlaceholder = state.network === "mainnet" ? "bc1p\u2026" : "tb1p\u2026";
  const explorerUrl = sentTxid
    ? buildExplorerUrl({ kind: "btc", txid: sentTxid, network: state.network })
    : "";
  const title = useMemo(
    () => (summary ? inscriptionTitle(summary) : "Inscription"),
    [summary]
  );

  // ── Early-return states ────────────────────────────────────────
  if (!inscriptionId) {
    return (
      <div className="send-form-shell">
        <div className="page-header">
          <h2 className="page-title">Send Inscription</h2>
          <div className="page-subtitle">No inscription was specified.</div>
        </div>
        <button className="btn btn-secondary btn-full" onClick={() => navigate("/collectibles")}>
          Back to collectibles
        </button>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="send-form-shell">
        <BackBar onBack={() => navigate("/collectibles")} />
        <div className="page-header">
          <h2 className="page-title">Send Inscription</h2>
        </div>
        <ErrorBanner message={loadError} />
        {loadRetryable && (
          <button
            className="btn btn-primary btn-full"
            style={{ marginBottom: 8 }}
            onClick={() => setReloadKey((k) => k + 1)}
          >
            Try again
          </button>
        )}
        <button className="btn btn-secondary btn-full" onClick={() => navigate("/collectibles")}>
          Back to collectibles
        </button>
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="send-form-shell">
        <div className="page-header">
          <h2 className="page-title">{"Loading\u2026"}</h2>
        </div>
      </div>
    );
  }

  if (gateAccount) {
    return (
      <div className="send-form-shell">
        <SessionBootstrapper
          account={gateAccount}
          onReady={() => {
            setGateAccount(null);
            void handleSign();
          }}
          onCancel={() => setGateAccount(null)}
        />
      </div>
    );
  }

  // ── Sent terminal state ────────────────────────────────────────
  if (step === "sent") {
    return (
      <div className="send-form-shell">
        <div className="send-success">
          <div className="send-success-badge" aria-hidden>✓</div>
          <h2 className="send-success-title">Inscription sent</h2>
          <div className="send-success-subtitle">
            {title} is broadcasting on the Bitcoin network.
          </div>
          {sentTxid && <div className="send-success-txid">{sentTxid}</div>}
          {explorerUrl && (
            <a
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sm btn-secondary"
            >
              View on Mempool {"\u2192"}
            </a>
          )}
        </div>
        <button className="btn btn-primary btn-full" onClick={() => navigate("/collectibles")}>
          Done
        </button>
      </div>
    );
  }

  // ── Confirm step ───────────────────────────────────────────────
  if (step === "confirm" && prepared) {
    return (
      <div className="send-form-shell">
        <BackBar
          onBack={() => {
            setStep("form");
            setError("");
          }}
          disabled={signing}
        />
        <div className="page-header">
          <h2 className="page-title">Review</h2>
          <div className="page-subtitle">Double-check the details before signing this transaction.</div>
        </div>

        {!canSign && activeAccount && <WatchOnlyNotice label={activeAccount.label} />}
        {error && <ErrorBanner message={error} />}

        <div className="review-card">
          <div className="review-row">
            <div className="review-row-label">Asset</div>
            <div className="review-row-value">
              <span className="review-row-primary">{title}</span>
              <span className="review-row-sub">{summary.content_type}</span>
            </div>
          </div>
          <div className="review-row">
            <div className="review-row-label">To</div>
            <div className="review-row-value">
              <span className="review-row-mono">{prepared.toAddress}</span>
            </div>
          </div>

          <div className="review-section">
            <div className="review-section-label">Network Fee</div>
            <div className="review-section-row">
              <span className="label">Postage</span>
              <span className="value">{prepared.recipientSats.toLocaleString()} sats</span>
            </div>
            <div className="review-section-row">
              <span className="label">Fee</span>
              <span className="value">
                {prepared.feeSats.toLocaleString()} sats ({formatBtcAmount(prepared.feeSats)} BTC)
              </span>
            </div>
            <div className="review-section-row">
              <span className="label">Fee rate</span>
              <span className="value">{prepared.feeRate.toFixed(1)} sat/vB</span>
            </div>
            <div className="review-section-row">
              <span className="label">Inputs</span>
              <span className="value">1 inscribed + {prepared.btcInputCount} BTC</span>
            </div>
            {prepared.changeSats > 0 && (
              <div className="review-section-row">
                <span className="label">BTC change</span>
                <span className="value">{prepared.changeSats.toLocaleString()} sats</span>
              </div>
            )}
          </div>
        </div>

        {signStatus && (
          <div className="form-field-hint" style={{ marginBottom: 8 }}>
            {signStatus}
          </div>
        )}

        <button
          className="btn btn-primary btn-full"
          onClick={handleSign}
          disabled={signing || !canSign}
        >
          {signing
            ? (signStatus || "Signing\u2026")
            : activeAccount && signerInfo(activeAccount).external
              ? signerInfo(activeAccount).approveLabel
              : "Sign & Send"}
        </button>
      </div>
    );
  }

  // ── Form step ──────────────────────────────────────────────────
  const handleCancelToCollectibles = () => {
    void clearSendForm();
    navigate("/collectibles");
  };
  return (
    <div className="send-form-shell">
      <BackBar onBack={handleCancelToCollectibles} />
      <div className="page-header">
        <h2 className="page-title">Send {title}</h2>
        <div className="page-subtitle">Enter the recipient address.</div>
      </div>

      {!canSign && activeAccount && <WatchOnlyNotice label={activeAccount.label} />}

      <div className="asset-summary-chip">
        {indexer && (
          <div className="asset-icon" aria-hidden style={{ padding: 0, overflow: "hidden" }}>
            <InscriptionThumb indexer={indexer} summary={summary} size={40} />
          </div>
        )}
        <div className="asset-summary-chip-info">
          <div className="asset-summary-chip-name">{title}</div>
          <div className="asset-summary-chip-sub">Ordinal inscription</div>
        </div>
      </div>

      {error && <ErrorBanner message={error} />}

      <div className="form-field">
        <div className="form-field-header">
          <label className="form-field-label" htmlFor="send-inscription-recipient">
            Recipient address
          </label>
        </div>
        <div className="form-field-input">
          <input
            id="send-inscription-recipient"
            type="text"
            value={recipient}
            onChange={(e) => setRecipient(normalizeBtcAddress(e.target.value))}
            placeholder={networkPlaceholder}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        {recipientCheck.reason === "wrong-network" && (
          <div className="approve-risk approve-risk-danger" style={{ marginTop: 6 }}>
            This address is for {state.network === "mainnet" ? "Testnet" : "Mainnet"}.
          </div>
        )}
        {recipientCheck.reason === "invalid" && btcAddressReady(recipientCheck.address) && (
          <div className="approve-risk approve-risk-danger" style={{ marginTop: 6 }}>
            {INVALID_BTC_ADDRESS_MESSAGE}
          </div>
        )}
        <div className="form-field-hint">
          The entire inscribed output is sent to the recipient; the network fee is paid from your plain BTC.
        </div>
      </div>

      <button
        className="btn btn-primary btn-full"
        onClick={handleContinue}
        disabled={!canContinue || preparing}
      >
        {preparing ? "Preparing\u2026" : "Review"}
      </button>
    </div>
  );
}

// Copy of SendRune.tsx's helper. Inlined to avoid a circular import;
// a future consolidation PR can move both into a shared utility.
function hexToBase64(hex: string): string {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
