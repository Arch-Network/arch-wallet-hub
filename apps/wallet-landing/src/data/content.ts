export interface StoryChapter {
  id: string;
  label: string;
  kicker: string;
  headline: string;
  body: string;
  specs: string[];
  image: string;
  imageAlt: string;
}

export const STORY_CHAPTERS: readonly StoryChapter[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    kicker: "Unified Balance",
    headline: "Spot assets and Prime equity in one place.",
    body: "See Bitcoin, ARCH, APL tokens, Runes, and your Arch Prime account together. Send, receive, and swap aBTC or aUSD without leaving the toolbar.",
    specs: [
      "Live USD valuation across Bitcoin and Arch Mainnet",
      "Direct Send, Receive, and in-wallet Swap",
      "Instant Prime equity and PnL status at a glance",
    ],
    image: "/images/1-dashboard-dark.png",
    imageAlt:
      "Arch Prime Wallet dark mode dashboard showing $19,282.25 balance, Send, Receive, and Swap actions, and live Arch Prime equity",
  },
  {
    id: "prime",
    label: "Prime",
    kicker: "Live Margin",
    headline: "Perps health right in your browser bar.",
    body: "Check account equity, free collateral, withdrawable balance, margin ratio, and open cross or isolated positions in real time, then open Arch Prime in one click.",
    specs: [
      "Equity, unrealized PnL, and maintenance margin",
      "Open positions with mark price and liquidation distance",
      "Direct handoff to app.arch.network for order execution",
    ],
    image: "/images/2-prime-portfolio-dark.png",
    imageAlt:
      "Arch Prime Wallet portfolio screen showing $14,820.50 perps equity, 18.4% healthy margin ratio, and open BTC-PERP and SOL-PERP positions",
  },
  {
    id: "btc-deposit",
    label: "BTC Deposit",
    kicker: "Native BTC Bridge",
    headline: "Bridge Bitcoin straight into Prime collateral.",
    body: "Move native BTC into your Arch Prime Main account as aBTC directly from the extension. Bridge limits, fees, and confirmation timing are shown upfront before you sign.",
    specs: [
      "Deposit, Withdraw, and Transfer in one funding flow",
      "Transparent bridge limits and fee disclosure",
      "Settles as aBTC in three Bitcoin confirmations",
    ],
    image: "/images/3-btc-deposit-dark.png",
    imageAlt:
      "Arch Prime Wallet BTC deposit screen with 0.05 BTC amount, bridge fee notice, and Review deposit button",
  },
  {
    id: "ausd-deposit",
    label: "aUSD Deposit",
    kicker: "Stablecoin Funding",
    headline: "Fund aUSD from Ethereum USDC in seconds.",
    body: "Scan a QR code or copy your dedicated Ethereum USDC address to credit aUSD directly to your Perps account for margin trading, lending, or borrowing.",
    specs: [
      "Dedicated Ethereum USDC deposit address",
      "One-click copy and scannable QR for desk transfers",
      "Clear asset and minimum deposit guardrails",
    ],
    image: "/images/4-ausd-deposit-dark.png",
    imageAlt:
      "Arch Prime Wallet aUSD deposit screen with QR code, Ethereum USDC deposit address, and Copy address button",
  },
];

export interface CustodyRow {
  title: string;
  mechanism: string;
  description: string;
}

export const CUSTODY_ROWS: readonly CustodyRow[] = [
  {
    title: "Passkey or Email",
    mechanism: "Turnkey non-custodial enclaves",
    description:
      "Sign in with iCloud Keychain, 1Password, a hardware security key, or an email code. Private keys stay isolated in Turnkey and are never exposed to Arch.",
  },
  {
    title: "12-Word Recovery Phrase",
    mechanism: "Local encrypted vault",
    description:
      "Generate or import a standard BIP-39 phrase encrypted directly on your machine and unlocked only with your wallet password.",
  },
  {
    title: "Linked Wallets",
    mechanism: "External signer bridge",
    description:
      "Connect Xverse, UniSat, or Phantom alongside Ethereum or Solana sign-in, or watch desk addresses while keys remain in your existing wallet.",
  },
];

export interface SecurityRule {
  label: string;
  title: string;
  detail: string;
}

export const SECURITY_RULES: readonly SecurityRule[] = [
  {
    label: "Origin Guard",
    title: "Offline phishing and Punycode detection",
    detail:
      "Every approval inspects the requesting hostname against an offline blocklist, flags IDN Punycode, and scores visual lookalikes without phoning home.",
  },
  {
    label: "Spend Policy",
    title: "Per-site daily spend caps",
    detail:
      "Cap daily ARCH and Bitcoin outflows per connected site. Limits are enforced inside the extension service worker and locked behind your password.",
  },
  {
    label: "Clear Intent",
    title: "Human-readable transaction approvals",
    detail:
      "Bitcoin PSBTs, ARCH transfers, and APL token calls are decoded into exact amounts, recipients, and fees before you confirm.",
  },
  {
    label: "Blind-Sign Gate",
    title: "Explicit warnings on opaque payloads",
    detail:
      "Untrusted third-party sites requesting raw hashes or undecodable message signatures trigger a clear blind-signing warning.",
  },
];

export const DEVELOPER_CODE_SNIPPET = `const provider = window.arch;
if (!provider?.isArchWallet) {
  throw new Error("Install Arch Prime Wallet to connect.");
}

// Connect and inspect the active Bitcoin + Arch account
const account = await provider.connect();
const balance = await provider.getBalance();

// Verified ARCH transfer (decoded in the approve window)
const { txid } = await provider.sendTransfer({
  to: recipientArchAddress,
  lamports: "250000000",
});

// 64-byte Schnorr signature for custom Arch programs
const { signature64Hex } = await provider.signArchMessageHash(messageHash);

provider.on("accountChanged", (next) => {
  console.log("Active account:", next?.archAddress);
});`;

export interface ProviderSurface {
  symbol: string;
  summary: string;
}

export const PROVIDER_SURFACES: readonly ProviderSurface[] = [
  {
    symbol: "window.arch",
    summary: "Accounts, balances, ARCH and APL token transfers, and message signing.",
  },
  {
    symbol: "signArchMessageHash()",
    summary: "64-byte Schnorr signatures compatible with @arch-network/arch-sdk.",
  },
  {
    symbol: "window.bitcoinArch",
    summary: "Dedicated Bitcoin PSBT provider with Wallet Standard registration.",
  },
];
