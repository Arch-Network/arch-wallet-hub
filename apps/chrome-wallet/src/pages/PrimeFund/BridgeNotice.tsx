import LoadErrorBanner from "../../components/LoadErrorBanner";
import { fundingErrorText } from "../../prime/funding-copy";
import { FundingError, type FundingErrorCode } from "../../prime/funding-types";

interface BridgeNoticeProps {
  /** The status couldn't be read. */
  error: string | null;
  onRetry: () => void;
  /** Why the bridge isn't taking requests. */
  blocked: FundingErrorCode | null | undefined;
}

export default function BridgeNotice({ error, onRetry, blocked }: BridgeNoticeProps) {
  return (
    <>
      {error && <LoadErrorBanner message={error} onRetry={onRetry} style={{ marginBottom: 0 }} />}
      {blocked && (
        <div className="prime-bridge-notice" role="status" data-testid="prime-fund-paused">
          {fundingErrorText(new FundingError(blocked))}
        </div>
      )}
    </>
  );
}
