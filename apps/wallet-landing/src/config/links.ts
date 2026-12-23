/**
 * Official Chrome Web Store listing ID for Arch Wallet (published via
 * `.github/workflows/release-chrome-wallet.yml` as CWS_EXTENSION_ID).
 * Override at build time with `VITE_CWS_EXTENSION_ID` if needed.
 */
export const DEFAULT_CWS_EXTENSION_ID = "gkkpjeinjoglmlngnjaehlkkepehjkei";

export const WALLET_VERSION = "0.11.1";

export const SITE_URL = "https://wallet.arch.network";
export const ARCH_PRIME_URL = "https://app.arch.network";
export const GITHUB_REPO_URL = "https://github.com/Arch-Network/arch-wallet-hub";
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases/latest`;
export const SECURITY_DOC_URL = `${GITHUB_REPO_URL}/blob/main/SECURITY.md`;
export const PRIVACY_POLICY_URL = `${GITHUB_REPO_URL}/blob/main/PRIVACY_POLICY.md`;
export const CHROME_WALLET_SOURCE_URL = `${GITHUB_REPO_URL}/tree/main/apps/chrome-wallet`;
export const WALLET_HUB_SDK_URL = `${GITHUB_REPO_URL}/tree/main/packages/wallet-hub-sdk`;

const envCwsId = import.meta.env.VITE_CWS_EXTENSION_ID as string | undefined;

export const CWS_EXTENSION_ID =
  envCwsId === undefined ? DEFAULT_CWS_EXTENSION_ID : envCwsId.trim();

export const CHROME_WEB_STORE_URL = CWS_EXTENSION_ID
  ? `https://chromewebstore.google.com/detail/arch-wallet/${CWS_EXTENSION_ID}`
  : GITHUB_RELEASES_URL;

export const PRIMARY_INSTALL_LABEL = CWS_EXTENSION_ID
  ? "Add to Chrome"
  : "Download Extension";
