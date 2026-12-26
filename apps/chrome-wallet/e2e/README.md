# Chrome wallet functional E2E tests

Run from `apps/chrome-wallet`:

```bash
npm run test:e2e
```

The suite builds and loads the real WXT MV3 extension in Playwright's
Chromium channel. Each test uses a new temporary Chrome profile and creates a
synthetic encrypted keystore with a deterministic account. Indexer responses
are intercepted at the browser boundary, so BTC send preparation does not
contact the Wallet Hub, indexer, or Bitcoin network.

Covered flows:

- fresh onboarding and locked-keystore password rejection;
- a new wallet starting on Mainnet, then switching to Testnet and back;
- an error banner's "Copy error details": the report on the clipboard;
- an error banner's "Send report": the reference shown for a failed Hub
  request, nothing posted before the confirmation, and the report the mocked
  Hub receives, including the service worker's log;
- the passkey window: the wait banner and its Cancel, and a passkey that
  belongs to another wallet being reported at unlock with a retry;
- recovery checkpoint route restoration;
- Bitcoin send review / PSBT preparation from fixture UTXOs and fee tiers;
- a real content-script/injected-provider dapp connect approval and a signing
  request rejection;
- a page left open while the extension reloads: its waiting request is failed
  by name and its next one is answered without a page reload; and a page whose
  extension was turned off, which is told to reload;
- several windows sharing one wallet: a change in the popup and one in the
  service worker both kept; a dapp transfer approved in two windows sent once,
  not reported as rejected when its window closes mid-send, answered after more
  than two minutes, and refused once expired; and Lock taking effect while the
  session cleanup hangs;
- the encryption key and recovery phrases staying in the service worker while a
  recovery-phrase wallet unlocks, signs in to the Hub, sends ARCH and BTC and
  locks; a website refused by the wallet's internal messages; and a stopped
  service worker coming back locked, with a waiting request still there after
  Unlock;
- `arch.getBalance()` through the real provider and bridge: its answer, and
  its errors for an unconnected site, a site without read access and a failed
  read;
- 12 `connect()` calls at once, or calls from two tabs of one site, sharing one
  approval window and all getting its answer;
- a connection that can't be saved being reported instead of shown as approved;
- failed balance reads on Send and Swap shown as unavailable, then loaded by
  Retry;
- a damaged spend log blocking a site that has a daily spend cap;
- daily spend caps enforced by the service worker: a transfer under the cap
  sent and counted, one over it blocked with the reason until the cap is raised
  with the wallet password, a page that skips its own checks refused at every
  step, two approvals at once not both fitting, token transfers and blind
  signatures asking for the password, and a PSBT counted with its fee;
- a transaction hash signed only after its blind-signing risk is accepted;
- an indexer route that failed being asked again after its cooldown.

A passkey sign-in that succeeds, email OTP, and transaction broadcast are
deliberately outside this suite: they require a live credential or
production-like signing service. The passkey tests use Chromium's virtual
authenticator and a stubbed Turnkey reply, so they cover the wallet's handling
of a rejected passkey, not Turnkey itself. The other tests stop at the
security-critical local boundaries (consent, request routing, and unsigned
transaction preparation) rather than using fragile credential automation or a
real wallet seed.
