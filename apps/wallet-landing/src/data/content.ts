export interface WalletScreen {
  id: string;
  tabLabel: string;
  eyebrow: string;
  title: string;
  description: string;
  highlights: string[];
  image: string;
  imageAlt: string;
  caption: string;
}

export const WALLET_SCREENS: readonly WalletScreen[] = [
  {
    id: "dashboard",
    tabLabel: "Dashboard",
    eyebrow: "01 / Unified Portfolio",
    title: "Spot balances and Prime equity in one view",
    description:
      "Track Bitcoin, ARCH, APL tokens, Runes, and your live Arch Prime perps equity from a single balance screen. Send, receive, and swap without leaving the browser toolbar.",
    highlights: [
      "Unified mainnet USD valuation across spot and Arch Prime accounts",
      "Direct Send, Receive, and in-wallet aBTC / aUSD Swap actions",
      "Live Arch Prime health status and unrealized PnL summary card",
    ],
    image: "/images/1-dashboard-dark.png",
    imageAlt:
      "Arch Wallet dark mode dashboard showing $19,282.25 balance, Send, Receive, and Swap actions, and live Arch Prime equity card",
    caption: "Dashboard view (Mainnet, Dark Prime Mode)",
  },
  {
    id: "prime-portfolio",
    tabLabel: "Prime",
    eyebrow: "02 / Live Margin & Positions",
    title: "Monitor Arch Prime perps and margin health",
    description:
      "Inspect perps account equity, free collateral, withdrawable balance, maintenance margin, and open cross or isolated positions in real time, then jump straight into Arch Prime.",
    highlights: [
      "Real-time equity, unrealized PnL, and margin ratio progress bar",
      "Open positions with leverage, mark price, and liquidation distance",
      "One-click launch into app.arch.network for full order execution",
    ],
    image: "/images/2-prime-portfolio-dark.png",
    imageAlt:
      "Arch Wallet Prime tab showing $14,820.50 perps account equity, 18.4% healthy margin ratio, and open BTC-PERP and SOL-PERP positions",
    caption: "Arch Prime Portfolio tab (Read-only live margin monitor)",
  },
  {
    id: "btc-deposit",
    tabLabel: "BTC Deposit",
    eyebrow: "03 / Native BTC Funding",
    title: "Deposit BTC directly into Arch Prime",
    description:
      "Bridge native Bitcoin straight into your Arch Prime Main account as aBTC from inside the extension. See available balance, bridge limits, fees, and confirmation timing before you sign.",
    highlights: [
      "Built-in Deposit, Withdraw, and Transfer controls for Arch Prime",
      "Upfront bridge limits, fee disclosure, and 3-confirmation settlement info",
      "Clear review step before any Bitcoin transaction is signed",
    ],
    image: "/images/3-btc-deposit-dark.png",
    imageAlt:
      "Arch Wallet Fund Arch Prime BTC deposit screen with 0.05 BTC amount, bridge fee disclosure, and Review deposit button",
    caption: "Fund Arch Prime: Native BTC to aBTC deposit flow",
  },
  {
    id: "ausd-deposit",
    tabLabel: "aUSD Deposit",
    eyebrow: "04 / Stablecoin Collateral",
    title: "Fund aUSD collateral from Ethereum USDC",
    description:
      "Top up your Arch Prime Perps collateral with a dedicated Ethereum USDC deposit address and scannable QR code. Funds arrive automatically as aUSD ready for trading, lending, or borrowing.",
    highlights: [
      "Dedicated Ethereum USDC deposit address with instant one-click copy",
      "High-contrast QR code for mobile and custody desk transfers",
      "Explicit asset and minimum deposit guardrails to prevent mis-sends",
    ],
    image: "/images/4-ausd-deposit-dark.png",
    imageAlt:
      "Arch Wallet Fund Arch Prime aUSD deposit screen showing QR code, Ethereum USDC deposit address, and Copy address button",
    caption: "Fund Arch Prime: Ethereum USDC to Perps aUSD deposit flow",
  },
];

export interface OnboardingMethod {
  badge: string;
  title: string;
  description: string;
  custodyNote: string;
}

export const ONBOARDING_METHODS: readonly OnboardingMethod[] = [
  {
    badge: "Turnkey Non-Custodial",
    title: "Passkey or Email",
    description:
      "Create an account in seconds using iCloud Keychain, 1Password, a hardware security key, or an email verification code.",
    custodyNote: "Isolated Turnkey enclaves. Arch never sees your private key.",
  },
  {
    badge: "Local Keystore",
    title: "12-Word Recovery Phrase",
    description:
      "Generate or import a standard BIP-39 recovery phrase encrypted locally on your device and unlocked with your wallet password.",
    custodyNote: "Keys stay inside your browser's encrypted local vault.",
  },
  {
    badge: "Bring Your Wallet",
    title: "Link Existing Wallets",
    description:
      "Connect Xverse, UniSat, or Phantom alongside Ethereum or Solana sign-in, or add watch-only addresses to track desks.",
    custodyNote: "Linked accounts always sign inside their original wallet.",
  },
];

export interface CapabilityItem {
  eyebrow: string;
  title: string;
  description: string;
  metrics: string;
}

export const CAPABILITIES: readonly CapabilityItem[] = [
  {
    eyebrow: "Prime Brokerage",
    title: "Built for Arch Prime workflows",
    description:
      "Deposit BTC and aUSD, monitor perps margin ratio, swap between aBTC and aUSD, and manage lending and borrowing collateral across app.arch.network from one extension.",
    metrics: "BTC, aBTC, aUSD, ARCH, APL",
  },
  {
    eyebrow: "Workspace Mode",
    title: "Toolbar popup or Chrome Side Panel",
    description:
      "Open Arch Wallet as a fast 400x600 toolbar popup for quick approvals, or dock it persistently in Chrome's Side Panel next to your Arch Prime trading terminal.",
    metrics: "Popup + Fluid Side Panel",
  },
  {
    eyebrow: "Multi-Asset History",
    title: "Bitcoin and Arch activity unified",
    description:
      "Follow Bitcoin transactions, Arch program executions, APL token transfers, Runes, and inscriptions in one chronological ledger with direct explorer links.",
    metrics: "Mainnet + Testnet4",
  },
];

export interface SecurityGuardrail {
  tag: string;
  title: string;
  description: string;
}

export const SECURITY_GUARDRAILS: readonly SecurityGuardrail[] = [
  {
    tag: "Origin Verification",
    title: "Phishing and lookalike domain detection",
    description:
      "Every approval checks the requesting origin against a bundled offline blocklist, inspects Punycode IDN labels, and scores visual confusables before you sign.",
  },
  {
    tag: "Policy Controls",
    title: "Per-site daily spend caps",
    description:
      "Set daily ARCH and Bitcoin spending limits for any connected site. Caps are enforced directly inside the extension service worker and require your wallet password to change.",
  },
  {
    tag: "Decoded Signing",
    title: "Human-readable approval prompts",
    description:
      "Inspect exact asset amounts, recipient addresses, Bitcoin PSBT input and output summaries, and network fees in plain language before confirming a transaction.",
  },
  {
    tag: "Opaque Payload Guard",
    title: "Blind-signing warnings on untrusted sites",
    description:
      "When a third-party site requests a raw hash or opaque message signature that cannot be decoded, Arch Wallet surfaces an explicit blind-signing warning.",
  },
];

export const DEVELOPER_CODE_SNIPPET = `// Detect the Arch Wallet provider injected into Chrome
const provider = window.arch;
if (!provider?.isArchWallet) {
  throw new Error("Install Arch Wallet to connect.");
}

// Connect and read the active Bitcoin + Arch account
const account = await provider.connect();
const balance = await provider.getBalance();

// Submit a verified ARCH transfer (decoded in the approve prompt)
const { txid } = await provider.sendTransfer({
  to: recipientArchAddress,
  lamports: "250000000",
});

// Sign a 32-byte Arch SanitizedMessage hash for custom programs
const { signature64Hex } = await provider.signArchMessageHash(messageHash);

// React to account or network changes in real time
provider.on("accountChanged", (nextAccount) => {
  console.log("Active account:", nextAccount?.archAddress);
});`;

export interface DeveloperFeature {
  method: string;
  detail: string;
}

export const DEVELOPER_FEATURES: readonly DeveloperFeature[] = [
  {
    method: "window.arch",
    detail: "Connect, read balances, send ARCH and APL token transfers, and sign messages.",
  },
  {
    method: "signArchMessageHash()",
    detail: "Returns 64-byte Schnorr signatures ready for @arch-network/arch-sdk RuntimeTransactions.",
  },
  {
    method: "window.bitcoinArch",
    detail: "Dedicated Bitcoin provider and Wallet Standard registration for PSBT signing.",
  },
  {
    method: "Live Provider Events",
    detail: "Subscribe to connect, disconnect, lock, unlock, accountChanged, and networkChanged.",
  },
];
