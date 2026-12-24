export const SCREENS = [
  {
    id: "balances",
    title: "Your balances",
    body: "Bitcoin, ARCH, APL tokens and Runes, with a dollar total where there's a price. Send, receive and swap from the same screen.",
    image: "/images/wallet-home.png",
    alt: "Wallet home screen with a $22,910.00 total, Send, Receive and Swap buttons, and Bitcoin and ARCH balances",
  },
  {
    id: "prime",
    title: "Your Arch Prime account",
    body: "Equity, free collateral, margin ratio and every open position, with its liquidation price. The view is read-only. When you want to place or close a trade, one button takes you to Arch Prime.",
    image: "/images/prime-account.png",
    alt: "Arch Prime account screen with $14,820.50 equity, an 18.4% margin ratio, and open BTC and SOL perp positions",
  },
  {
    id: "funding",
    title: "Deposits and withdrawals",
    body: "Send BTC and it lands in your Prime account as aBTC after three confirmations. Or send USDC on Ethereum to your own deposit address and it arrives as aUSD. You see the limits and the bridge fee before you commit.",
    image: "/images/fund-btc.png",
    alt: "Fund Arch Prime screen with a 0.05 BTC deposit, the bridge fee, and a Review deposit button",
  },
] as const;

export const KEY_OPTIONS = [
  {
    title: "Passkey or email",
    body: "Sign in with iCloud Keychain, 1Password, a security key, or a code we email you. Your key is held by Turnkey in a secure enclave, and Arch never sees it.",
  },
  {
    title: "Recovery phrase",
    body: "Create or import 12 words. They're encrypted on your computer with your wallet password. If you lose both, we can't get them back for you.",
  },
  {
    title: "A wallet you already have",
    body: "Link Xverse, UniSat or Phantom and keep approving there. You can also add an address as watch-only.",
  },
] as const;

export const SIGNING_CHECKS = [
  {
    title: "Phishing sites",
    body: "The site's address is compared with a list of known phishing sites and with lookalikes of ours, such as a Cyrillic “с” in arch.network. The list ships with the extension, so the check runs on your computer.",
  },
  {
    title: "Transfers",
    body: "You see the amount, the recipient and the fee, read from the transaction itself.",
  },
  {
    title: "Blind signing",
    body: "Some requests are only a hash. For those you get a red warning and have to tick a box before you can sign.",
  },
  {
    title: "Daily caps",
    body: "Give any connected site a daily cap in ARCH or BTC. Changing the cap takes your password.",
  },
] as const;

export const CODE_SAMPLE = `const wallet = window.arch;
if (!wallet?.isArchWallet) {
  throw new Error("Arch Prime Wallet isn't installed");
}

const account = await wallet.connect();
const balance = await wallet.getBalance();

const { txid } = await wallet.sendTransfer({
  to: recipient,
  lamports: "250000000", // 0.25 ARCH
});

// messageHash is 32 bytes
const { signature64Hex } =
  await wallet.signArchMessageHash(messageHash);

wallet.on("accountChanged", (next) => {
  console.log(next?.archAddress);
});`;
