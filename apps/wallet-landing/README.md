# Arch Wallet Landing (`apps/wallet-landing`)

Marketing landing page for the Arch Wallet Chrome extension, targeting `https://wallet.arch.network`.

## Local Development

```bash
cd apps/wallet-landing
npm ci
npm run dev
```

## Typecheck & Production Build

```bash
cd apps/wallet-landing
npm run typecheck
npm run build
```

The static production bundle is emitted to `apps/wallet-landing/dist`.

## Configuration

The primary "Add to Chrome" CTA defaults to the published Arch Wallet Chrome Web Store listing (`gkkpjeinjoglmlngnjaehlkkepehjkei`) defined in `src/config/links.ts`.

To override the Chrome Web Store ID at build time (for example in an AWS Amplify environment variable):

```bash
VITE_CWS_EXTENSION_ID=gkkpjeinjoglmlngnjaehlkkepehjkei
```

If `VITE_CWS_EXTENSION_ID` is explicitly set to an empty string, the primary install CTA falls back to the latest GitHub Release archive.

## Hosted Passkey Page

`public/passkey.html` is intentionally shipped as a minimal empty HTML document so `https://wallet.arch.network/passkey.html` serves `200 OK` with `text/html` for Arch Wallet's hosted WebAuthn passkey ceremony (required by 1Password and iCloud Keychain).

## AWS Amplify Hosting (Preview & Production)

This repository includes a root `amplify.yml` configured for AWS Amplify monorepo hosting with `appRoot: apps/wallet-landing`.

### Initial Amplify Console Setup

1. Open **AWS Amplify Hosting** and connect `Arch-Network/arch-wallet-hub`.
2. Select **My app is a monorepo** and enter `apps/wallet-landing` as the root directory (Amplify sets `AMPLIFY_MONOREPO_APP_ROOT=apps/wallet-landing` automatically).
3. Amplify automatically picks up the root `amplify.yml` build specification:
   - `preBuild`: `npm ci`
   - `build`: `npm run build`
   - `artifacts.baseDirectory`: `dist`
4. Enable **Web previews** in Amplify Hosting (**Hosting > Previews**) so every pull request automatically gets an isolated preview URL.
5. Attach the custom domain `wallet.arch.network` to the `main` branch for production hosting.

### Recommended Amplify Custom Headers

In the Amplify Console (**Hosting > Custom headers**), add security and caching headers for `apps/wallet-landing`:

```yaml
customHeaders:
  - pattern: "**/*"
    headers:
      - key: Strict-Transport-Security
        value: "max-age=31536000; includeSubDomains; preload"
      - key: X-Content-Type-Options
        value: "nosniff"
      - key: X-Frame-Options
        value: "DENY"
      - key: Referrer-Policy
        value: "strict-origin-when-cross-origin"
      - key: Permissions-Policy
        value: "camera=(), microphone=(), geolocation=()"
  - pattern: "/fonts/*"
    headers:
      - key: Cache-Control
        value: "public, max-age=31536000, immutable"
  - pattern: "/assets/*"
    headers:
      - key: Cache-Control
        value: "public, max-age=31536000, immutable"
  - pattern: "/passkey.html"
    headers:
      - key: Cache-Control
        value: "no-store"
```
