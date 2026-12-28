# Arch Wallet — Privacy Policy

**Last Updated:** December 28, 2026

## Overview

Arch Wallet is a non-custodial cryptocurrency wallet browser extension for Arch Network and Bitcoin. This policy explains what the extension keeps on your device, what it sends, what our server keeps, and for how long.

In short:

- If you sign up with an email address, or add one for recovery, we store it.
- Our server, the Arch Wallet Hub, stores your public addresses and the transactions you prepare through it. It logs requests with their IP address.
- We never receive your password, your recovery phrase or your private keys.
- We don't sell your data, show ads, or collect analytics.

## What stays on your device

The extension keeps this in your browser's storage. Everything in the first list is encrypted with your password:

- Your wallets: names, public addresses, public keys, and your email address if you gave one
- The recovery phrase, and the optional extra passphrase, of any wallet you create from or import with a recovery phrase
- Sites you connected, what each may do, and your spending limits
- Contacts, recent recipients and settings

These are not encrypted with your password:

- A random installation id, and preferences such as theme and window size
- Scrambled (hashed) records of connected sites, so the wallet can recognise one while locked
- Session keys and tokens while you are signed in, and a Send form you have not finished
- Recent prices

The diagnostic log used for error reports is kept only in memory, and is gone when the extension or browser closes.

Your recovery phrase never leaves your device, except when you use "Import a recovery phrase" in Settings. That form belongs to Turnkey, and the phrase goes to Turnkey, not to us. We never receive your password, so we can't reset it.

## Where your keys are

- **Passkey, email, Ethereum and Solana sign-in:** [Turnkey](https://www.turnkey.com/), a non-custodial key provider, holds the keys and signs when you approve.
- **Recovery phrase wallets:** the phrase is encrypted on your device, and signing happens there.
- **Linked wallets** (Xverse, UniSat, Phantom): the keys stay in that wallet.
- **Watched addresses:** the extension has no key.

## What our server stores

The Arch Wallet Hub is run by Arch Network on Amazon Web Services. It stores:

- **Email address:** the one you sign in with, or give for recovery. We use it to find your wallet and to send you codes, not for marketing.
- **Wallet records:** your installation id, public addresses and public keys, sign-in method, and the addresses of wallets you link or sign in with.
- **Transactions and signatures:** for requests prepared through the Hub, the details (such as recipient and amount), your signature and the result.
- **Activity records:** events such as creating a wallet, signing in, recovering and signing, kept for security.
- **Request logs:** the time, the page requested (which can include a public address), your IP address, and your browser and system version. We use these to run the service, limit abuse and investigate problems.

## What the extension sends, and to whom

- **Arch Wallet Hub** (`hub.arch.network`): sign-in and recovery, balances and history for your public addresses, transactions, and test token requests. The Hub gets blockchain data from Arch and Bitcoin nodes and indexers.
- **Turnkey** (`turnkey.com`): your email address if you use one, sign-in codes, passkey public keys, and what you ask it to sign. Turnkey sends the email codes. See [Turnkey's privacy policy](https://www.turnkey.com/legal/privacy).
- **Arch Prime** (`app.arch.network`): your public address or key, to show your Arch Prime account and deposits.
- **Arch Network nodes:** public account addresses and block references, to check transactions.
- **CoinGecko** (`api.coingecko.com`): a request for the Bitcoin price. It contains no wallet information. See [CoinGecko's privacy policy](https://www.coingecko.com/en/privacy).
- **Token and collectible images, and site icons:** loaded from the address the token's creator or the site chose.
- **Sites you connect:** your public address, public key and selected network, and the signatures and transactions you approve. Your email address is never sent to them.

Whoever receives a request also sees your IP address, as with any website. Links to block explorers open only when you click them.

Blockchain transactions are public and permanent. Nobody, including us, can delete them.

### Error reports you send

When the extension shows an error, you can press "Send report". Nothing is sent unless you press it and then confirm. The report goes to the Arch Wallet Hub API and contains the error message, the Wallet Hub's reference id for the request that failed (when there is one), the extension version, the time, the screen you were on, the selected network, the type of wallet (for example passkey or email), your browser's user-agent string (browser and operating system version), and the extension's recent diagnostic log (failed requests, errors, and sign-in and session steps). Before it is sent, account ids are removed from the log, and anything that looks like a blockchain address, a transaction id, a public key, or an email address is replaced with a placeholder. Both steps work by recognising patterns and are not a guarantee: an identifier in a form or place they do not recognise would be sent as it is. The reference id lets the team that operates the Wallet Hub find the failed request in the Wallet Hub's own logs, and that request can include your public blockchain address. That team may also have each report posted to a Slack channel it uses, where the members of that channel can read it. That copy is delivered by Amazon Web Services' chat notification service and may be shortened to fit one message. "Copy error details" puts the same text on your clipboard without sending it, so you can read it first (the sent copy may leave out the oldest log lines to fit a size limit).

## What the extension does not do

- It does not collect analytics or telemetry.
- It does not use advertising or tracking cookies.
- It does not send us your browsing history, or the content of pages you visit.
- It does not sell your data, or share it for advertising or marketing.

## Permissions

| Permission | Purpose |
|---|---|
| `storage` | Keep your encrypted wallet and preferences on your device |
| `alarms` | Lock the wallet after a set time, and clear out old requests |
| `idle` | Lock the wallet when you step away |
| `activeTab` | Show the title and icon of the site that asks to connect |
| `sidePanel` | Open the wallet in the browser's side panel |
| `scripting` | Run the wallet's own code in pages it needs to talk to |
| `notifications` | Tell you when a transaction is sent or fails |
| `declarativeNetRequestWithHostAccess` | Make the wallet's passkey page load correctly |
| Access to all sites | Add the `window.arch` provider to pages, so any Arch-compatible app can ask to connect |

The camera is used only if you choose to scan a QR code, and the picture stays on your device.

## How long data is kept

- **On your device:** until you remove the extension. **Removing it also deletes any recovery phrase stored in it, so back the phrase up first.**
- **Email address, wallet records, transactions and activity records on our server:** kept until deleted. They are not removed automatically, and removing the extension does not delete them.
- **Request logs and error reports:** up to 365 days, after which the logging service removes them, usually within a few days.
- **Error reports copied to the team's Slack channel:** not covered by that limit. They are kept as long as the Slack workspace's own settings keep messages, which may be longer.

To ask what we hold about you, or to have it deleted, write to the developer email address on the [Chrome Web Store page](https://chromewebstore.google.com/detail/arch-wallet/gkkpjeinjoglmlngnjaehlkkepehjkei). Deleting your email address means you can no longer use it to recover a wallet.

## Changes to this policy

We may update this policy. Changes appear in this document with a new "Last Updated" date.

## Contact

For private questions, use the developer email address on the Chrome Web Store page. For anything else, open an issue at [https://github.com/Arch-Network/arch-wallet-hub/issues](https://github.com/Arch-Network/arch-wallet-hub/issues). Issues are public, so don't include personal information.
