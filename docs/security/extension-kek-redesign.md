# Extension key and recovery-phrase isolation (L1)

Status: **implemented** in `apps/chrome-wallet`. This started as a proposal
to move the wallet's encryption key out of `chrome.storage.session`. The
design below is what was built. "What changed from the proposal" lists the
differences.

## The problem

The wallet's state is encrypted in `chrome.storage.local` with an AES-GCM
Key-Encryption-Key (KEK) derived from the password (PBKDF2, 600k
iterations). Two things used to reach every extension page (popup,
sidepanel, approval windows):

- **The KEK.** It was mirrored, raw and extractable, into
  `chrome.storage.session` so each page could decrypt the state itself. Any
  code in any page could read it and decrypt everything.
- **The recovery phrases.** Since PR #235 the wallet can hold its own seeds
  (`localSeeds`). They were part of the state object every page loaded, and
  pages signed with them directly.

`chrome.storage.session` is not readable by content scripts or websites, so
the exposure was to a compromise inside our own pages, such as an XSS or a
malicious bundled dependency. With a phrase, such a compromise takes the
funds permanently, even after the wallet locks.

## The design

The background service worker is the only context that holds the KEK, reads
the decrypted state, or touches a recovery phrase. Pages ask it to act.

| Module | Runs in | Role |
| --- | --- | --- |
| `src/crypto/keystore.ts` | worker | Derives the KEK, encrypts and decrypts. The KEK is a non-extractable `CryptoKey` in a module variable and is never stored. |
| `src/state/wallet-vault.ts` | worker | Every operation on the decrypted state, including signing with a phrase. Strips `localSeeds` from anything it returns. |
| `src/messaging/vault-host.ts` | worker | Answers pages, publishes the lock marker, keeps the worker alive while unlocked. |
| `src/messaging/vault-rpc.ts` | both | The `WALLET_VAULT` message, the list of callable methods, and the encoding. |
| `src/state/vault-client.ts` | both | `vault`: calls the vault directly in the worker, by message in a page. |
| `src/state/wallet-store.ts` | both | What the UI and the worker's handlers already used. Now a thin layer over `vault`. |
| `src/crypto/keystore-public.ts` | both | What a page may know about the keystore: its status, its error types, password scoring. |

`src/state/__tests__/ui-isolation.test.ts` walks the import graph of the page
entrypoints and fails if any of them can reach `keystore.ts` or
`wallet-vault.ts`.

### Who may call

`background.ts` answers `WALLET_VAULT` only when `isInternalUiSender` says the
sender is one of our own pages. Only the methods in `VAULT_METHODS` can be
called. A website that sends the message through the content script gets
"Not authorized".

### Recovery phrases

- **State.** `AppState` declares `localSeeds?: never`. The stored shape,
  `StoredState`, is separate and used only in the worker.
- **Signing.** `signLocalArchPayload` and `signLocalPsbt` take an account id
  and what to sign, and return the signature. For an Arch message hash the page
  works out the BIP-322 digest, which involves no secret, and has the worker
  sign that. This keeps `bip322-js` out of `background.js`, which has a size
  budget (`scripts/check-bundle-size.mjs`). The key is still chosen by the address, or by each input's
  prevout, that is being signed for (S1). Funds at the address that version
  0.10.3 showed on other networks stay spendable.
- **Showing the phrase.** `getLocalSeed` needs the password every time, even
  while unlocked, and decrypts with a key derived from it (S4). This is the
  only method that returns a stored phrase.
- **Creating or importing.** The phrase is on screen in the onboarding page
  at this point, so it has to exist there. The page sends it to the worker
  to derive the addresses and again to save it.

### Lock, unlock and other windows

- **Lock** drops the KEK before anything is awaited (Q5). It then closes the
  Turnkey session and clears the Hub tokens, as before.
- `chrome.storage.session.arch_wallet_unlocked` is `true` while the wallet is
  unlocked. It is a signal, not a secret: open pages watch it to switch to or
  from the Unlock screen. Writing it by hand unlocks nothing.
- The raw key left by an older build (`arch_wallet_session_key`) is deleted
  each time the worker starts.

### Concurrency (M1, M2)

The Web Lock from PR #236 (`src/crypto/keystore-lock.ts`) is still held around
every read-modify-write. One worker now does all of them, but its calls
interleave at each `await`, so two windows could still overwrite each other's
changes without it. The claim and release guard against double sends in
`Approve.tsx` is unchanged. Approve now also checks that the wallet is still
unlocked before it claims a request (see below).

## Service worker lifetime

Chrome stops an extension's service worker after about 30 seconds without
activity, and the KEK goes with it. The proposal left the choice between
asking for the password again and keeping the worker alive to be made.

**Decision: keep the worker alive while the wallet is unlocked, and only
then.** Otherwise the wallet would lock after about 30 seconds of reading a
balance, and the auto-lock setting (15 minutes by default) would mean nothing.
The worker calls `chrome.runtime.getPlatformInfo()` every 20 seconds. This
ends when the wallet locks. The auto-lock alarm is set on every unlock, so it
does lock unless the user has turned auto-lock off.

Chrome's documentation advises against keeping a worker alive indefinitely. If
review or policy objects, removing the timer in `vault-host.ts` is safe. The
only effect is that the wallet locks sooner.

**If the worker stops anyway**, for example in a crash, the wallet is locked:

- The stored state is intact, since it is only ever replaced by one complete
  encrypted blob.
- Pending dapp requests are in `chrome.storage.session`, not in the worker, and
  survive. The approval window shows Unlock, then the same request again. (A
  browser restart or an extension update clears them, as it always has.)
- Open pages switch to Unlock when the worker next starts. That happens on
  the next message from any page, or within about a minute through the
  existing request-cleanup alarm.
- An approval clicked before the page notices stops there and shows Unlock. It
  doesn't claim the request or contact the Hub, so it can be approved again.
- Reads that lost their answer are repeated once. Writes and signatures are
  not, because they may already have happened: the page says the wallet
  restarted and asks the user to check.

## What this does not protect against

A compromised extension page can no longer take the key or a phrase from
storage or from the state it is given. It can still:

- ask for signatures while the wallet is unlocked;
- read whatever the user types or is shown in it, including the password at
  Unlock and a phrase during onboarding or after "Show phrase";
- listen to `chrome.runtime` messages, which reach every open extension page,
  and so see a password or a new phrase on its way from another page.

Turnkey sessions and Hub tokens are unchanged and still used from the pages,
where passkey prompts have to run. Neither can decrypt the wallet.

## What changed from the proposal

- **Whole operations instead of `KEYSTORE_READ` and `KEYSTORE_WRITE`.** Those
  would have handed pages the full state, phrases included, and split each
  read-modify-write across two messages.
- **Phrase signing moved to the worker.** The proposal predates seed wallets.
- **The M1 lock stays**, for the reason given above.
- **The legacy key is deleted when the worker starts**, not on first unlock,
  so it does not wait for the user.
- **Keepalive while unlocked** was chosen over asking again.

## Tests

- `src/state/__tests__/vault-isolation.test.ts`: the key is non-extractable
  and never stored, pages never receive `localSeeds`, signing, the
  password-gated phrase, worker restarts.
- `src/state/__tests__/ui-isolation.test.ts`: the import boundary.
- `src/messaging/__tests__/vault-rpc.test.ts`: encoding, errors and
  authorization.
- `e2e/key-isolation.spec.ts`: the built extension with a seed wallet, from
  unlock through Hub sign-in, signing, a send from the previous address,
  showing the phrase and locking. Also a website's attempt to call the vault,
  and a worker restart with a request waiting.

Playwright attaches to the service worker, which stops Chrome from shutting it
down when idle. The keepalive is therefore checked by hand: unlock, close every
wallet page, wait more than 30 seconds without DevTools attached to the worker,
and reopen the popup. It should still be unlocked.
