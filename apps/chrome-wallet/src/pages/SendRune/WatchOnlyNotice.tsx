/**
 * Shown at the top of the rune and inscription send forms for a
 * watch-only account. Same wording as the Send page's refusal, so the
 * user reads one explanation wherever they try to send from.
 */
export default function WatchOnlyNotice({ label }: { label: string }) {
  return (
    <div className="card watch-only-notice" role="note" style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 13, lineHeight: 1.5 }}>
        <strong>{label}</strong> is a watch-only address. The wallet can see its balance and
        history but cannot sign transactions. To send from this address, switch to a wallet that
        holds the signing key (a passkey, email, or linked external wallet).
      </div>
    </div>
  );
}
