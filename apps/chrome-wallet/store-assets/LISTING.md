# Chrome Web Store Listing

Use the content below when filling out the Chrome Web Store developer dashboard.

---

## Name

Arch Wallet

## Short Description (132 characters max)

The store takes this from `description` in `wxt.config.ts`, so it changes with a release, not in the dashboard:

Arch Network wallet for ARCH, APL tokens and Bitcoin

## Detailed Description

Arch Wallet is a non-custodial browser extension for Arch Prime and Arch Network. Hold ARCH, Arch tokens and Bitcoin, move them, and connect to apps from one place.

KEY FEATURES

• Portfolio: see your ARCH, token, Bitcoin and Rune balances together, with US dollar values on mainnet for assets that have a price.

• Send and receive: send ARCH, Arch tokens, BTC, Runes and inscriptions. Review the details before you sign, and receive with an address or QR code.

• Swap: swap between Arch Bitcoin (aBTC) and Arch USD (aUSD) inside the wallet.

• Collectibles: view your Bitcoin inscriptions and APL NFTs.

• Activity: follow Arch and Bitcoin transactions in one history, with links to block explorers.

• Your choice of sign-in: create a wallet with a passkey, an email code, an Ethereum or Solana wallet, or a 12-word recovery phrase. You can also import an existing recovery phrase, link Xverse, UniSat or Phantom, or watch an address.

• Connect to apps: compatible apps can request a connection and ask you to approve transactions and signatures. For Arch transactions, the wallet reads the transaction itself and shows what each step does before you sign.

• Light and dark: follow your system theme or pick one, and open the wallet as a popup or in the side panel.

KEYS

Keys for passkey and email wallets are held in Turnkey's non-custodial key infrastructure. Recovery phrase wallets are encrypted and stored on your device. Linked wallets keep their keys in the wallet you linked.

SUPPORTED NETWORKS

• Bitcoin (Testnet4 and Mainnet)
• Arch Network (Testnet and Mainnet)

On testnet you can request test ARCH from the built-in faucet.

Source code: https://github.com/Arch-Network/arch-wallet-hub

PERMISSIONS

This extension requests host access on all URLs to add the wallet provider to web pages, so that apps can ask to connect. See our privacy policy for details on data handling.

---

## Category

Productivity

## Language

English

## Privacy Policy URL

https://github.com/Arch-Network/arch-wallet-hub/blob/main/PRIVACY_POLICY.md

## Data Usage (Privacy tab)

Keep these answers in step with `PRIVACY_POLICY.md`. Tick:

- **Personally identifiable information:** the email address used for sign-in or recovery
- **Financial and payment information:** public addresses, and transactions prepared through the Wallet Hub
- **Authentication information:** emailed sign-in codes and session credentials. Passwords and recovery phrases are not sent to us
- **Location:** the Wallet Hub's request logs include the IP address

Leave the others unticked. All three certifications apply: data is not sold, not used for unrelated purposes, and not used for creditworthiness or lending.

## Single Purpose Description

Arch Wallet serves a single purpose: it is a cryptocurrency wallet that lets users manage Bitcoin and Arch Network assets and connect to decentralized applications. The extension requires host_permissions on all URLs because it injects a JavaScript provider object (window.arch) into web pages so that Arch-compatible apps can communicate with the wallet.

## Screenshots and Store Icon

Screenshots (1280x800, 24-bit PNG, recommended upload order):

1. `screenshot-home-light.png`: ARCH balance, actions and tokens
2. `screenshot-home-dark.png`: asset list and recent activity
3. `screenshot-send-light.png`: review step of an ARCH transfer
4. `screenshot-activity-dark.png`: Bitcoin and Arch history

Store icon (128x128):

- `store-icon-128.png`: the single-chevron mark, same file as `public/icon/128.png`

There are no promo tiles (440x280 or 1400x560 marquee) in this repository.

The screenshots are real renders of the built extension with a fixture mainnet
wallet; no balance, address or transaction shown is real. Regenerate them after
a UI change and commit the result:

```bash
cd apps/chrome-wallet
npm run screenshots
```

See `apps/chrome-wallet/screenshots/README.md` for prerequisites and capture
details.
