# Chrome Web Store screenshot harness

Captures **real** screenshots of the built Arch Wallet popup UI. It loads the
unpacked MV3 extension in Chromium with Playwright and produces two kinds of
output:

- **Store screenshots** (`capture-store.ts`): the four 1280×800 PNGs committed
  in `apps/chrome-wallet/store-assets/`. Each frames a real popup render of a
  fixture mainnet wallet beside a headline.
- **Review captures** (`capture.ts`, `capture-security.ts`): every screen in
  light and dark, written to `apps/chrome-wallet/.screenshots/`, which is
  **gitignored**.

## Prerequisites

```bash
cd apps/chrome-wallet
npm install
npx playwright install chromium   # required; new-headless build loads MV3 extensions
```

No `.env.local`, real wallet, passkey, or network service is required. The
harness creates an encrypted synthetic wallet and intercepts its fixture
Indexer responses at the browser boundary. The resulting screens are real
extension renders populated with non-sensitive testnet data.

## Run

```bash
cd apps/chrome-wallet
npm run screenshots          # builds the extension, then captures
# Debug visibly (headed) if the extension won't load headlessly:
HEADED=1 npm run screenshots
```

Outputs: `apps/chrome-wallet/store-assets/screenshot-*.png`, composites in
`apps/chrome-wallet/.screenshots/<screen>-<theme>.png`, raw review
captures in `.screenshots/review/`, and a `manifest.json` listing exactly which
screens were captured vs skipped (and why).

## Screens

| Screen       | Needs seed? | Notes                                  |
| ------------ | ----------- | -------------------------------------- |
| `onboarding` | no          | Welcome / create-wallet landing        |
| `unlock`     | no          | Locked keystore (synthesized, no secret) |
| `dashboard`  | synthetic  | Portfolio with fixture balances        |
| `send`       | synthetic  | Send form with fixture fee tiers       |
| `receive`    | synthetic  | Receive / QR                           |
| `history`    | synthetic  | Activity empty state                   |
| `settings`   | synthetic  | Settings                               |

Each is captured in both `light` and `dark`.

The `unlock` screen uses a structurally valid but empty sealed keystore (same
AES-GCM/PBKDF2 crypto as the app) that is **never unlocked**. The data-rich
screens use a separate encrypted synthetic wallet, unlocked with its constant
password, and testnet fixture data. Neither state contains a real credential, private
key, or live account.

## Store screenshots

The store wallet and its indexer responses live in `lib/store-fixtures.ts`; its
history adds up to the balances shown. The layout is in `lib/store-tile.ts`,
and the headlines are in `capture-store.ts`. A run rewrites the committed
files, so review and commit any change to them.

## Review captures

Alongside the listing composites, the harness writes raw, uncomposited PNGs to
`.screenshots/review/` for design review. The synthetic wallet holds one
account of each kind (`screenshots/lib/fixtures.ts`), and each capture selects
one of them as active:

| Fixture          | Signer          | Bitcoin addresses (Testnet4)                       |
| ---------------- | --------------- | -------------------------------------------------- |
| `native-email`   | Arch, email     | One Taproot address, 250,000 sats                  |
| `native-passkey` | Arch, passkey   | One Taproot address, empty                         |
| `xverse`         | Xverse (linked) | Payment P2SH 120,000 + 15,000 pending; ordinals P2TR 30,000 (10,000 protected) |
| `unisat`         | UniSat (linked) | One Taproot address for both purposes, 64,000 sats |
| `watch`          | Watch-only      | One Taproot address, 1,500,000 sats                |

Home, Settings and two Approve requests (an ARCH transfer that exceeds the
balance, and a blind Arch transaction signature) are captured in light and dark
at every size, as `<screen>-<size>-<theme>.png`. The Approve requests are
synthetic entries in session storage; nothing is signed or submitted.

Surfaces: the 400×600 toolbar popup (400×640 for the captures above, the size
of an approval window), a 360×600 narrow side panel, and a
1000×800 wide side panel. The popup is fixed at 400px wide, so 360px only
occurs in the side panel. `history-failure` makes the Bitcoin history endpoint
return 502 to capture the error state.

The empty Collectibles page is captured in the popup in both themes, as
`collectibles-empty-<theme>.png`.

`capture-security.ts` adds, in light and dark: mainnet approvals of an ARCH and
an unknown-token transfer, the passkey banner during a passkey approval (popup
and wide side panel), the recovery phrase step, and the ceremony page the
extension injects into `passkey.html` (stubbed, so nothing reaches
wallet.arch.network).

Fixture responses follow each indexer endpoint's real shape: sub-routes
(`/txs`, `/utxo`, `/runes`, `/inscriptions`) are matched before the address
summary. CoinGecko is intercepted with a fixed BTC price and no ARCH entry,
so the captures show how the wallet renders an unpriced asset.

## Uploading to the Chrome Web Store

1. Review the PNGs in `store-assets/`.
2. Go to the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)
   → the Arch Wallet item → **Store listing** → **Screenshots**.
3. Upload them in the order given in `store-assets/LISTING.md` (CWS accepts
   1280×800 or 640×400; these are 1280×800).
4. Save the draft and submit for review.

The other captures are regression and design coverage, not listing material. If
the listing needs live-account data instead of fixtures, capture it manually
from an unlocked testnet-only wallet and redact addresses or balances as
needed; never export or commit extension storage.
