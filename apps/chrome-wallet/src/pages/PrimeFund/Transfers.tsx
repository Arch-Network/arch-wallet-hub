import DeepLinkCard from "./DeepLinkCard";

const TRANSFERS = [
  ["Main and Perps", "Fund perps, or take free collateral back"],
  ["Main and Lend", "Supply to a lending market, or take it back"],
  ["Between sub-accounts", "Move a balance to another numbered account"],
];

/** Links out: Arch Prime publishes no way to build these that the wallet could check before signing. */
export default function Transfers({ onDepositToPerps }: { onDepositToPerps: () => void }) {
  return (
    <DeepLinkCard title="Move funds inside Arch Prime">
      <p className="prime-fund-note">
        The wallet can't check these transfers before signing yet, so they're made in the Arch Prime app.
      </p>
      <ul className="prime-fund-list">
        {TRANSFERS.map(([name, detail]) => (
          <li key={name}>
            <strong>{name}</strong>
            <span>{detail}</span>
          </li>
        ))}
      </ul>
      <p className="prime-fund-note">
        New funds can skip this step:{" "}
        <button type="button" className="prime-fund-inline" onClick={onDepositToPerps}>
          deposit USDC straight to Perps or Lend
        </button>
        .
      </p>
    </DeepLinkCard>
  );
}
