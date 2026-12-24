import { ApiKeyStamper } from "@turnkey/api-key-stamper";
import { TurnkeyClient } from "@turnkey/http";
import {
  extractOtpId,
  waitForActivity,
  type TurnkeyActivityLike
} from "./activity.js";

type CreateBitcoinWalletParams = {
  walletName: string;
  /**
   * Turnkey-supported Bitcoin address formats.
   * Example: ADDRESS_FORMAT_BITCOIN_TESTNET_P2WPKH
   */
  addressFormat:
    | "ADDRESS_FORMAT_BITCOIN_MAINNET_P2WPKH"
    | "ADDRESS_FORMAT_BITCOIN_TESTNET_P2WPKH"
    | "ADDRESS_FORMAT_BITCOIN_SIGNET_P2WPKH"
    | "ADDRESS_FORMAT_BITCOIN_REGTEST_P2WPKH"
    | "ADDRESS_FORMAT_BITCOIN_MAINNET_P2TR"
    | "ADDRESS_FORMAT_BITCOIN_TESTNET_P2TR"
    | "ADDRESS_FORMAT_BITCOIN_SIGNET_P2TR"
    | "ADDRESS_FORMAT_BITCOIN_REGTEST_P2TR";
  /**
   * BIP32 derivation path string.
   * Example for testnet p2wpkh: m/84'/1'/0'/0/0
   */
  path: string;
};

type CreateBitcoinWalletResult = {
  walletId: string;
  addresses: string[];
  activityId: string;
};

type CreateSubOrganizationWithWalletParams = {
  subOrganizationName: string;
  rootUser: {
    userName: string;
    userEmail?: string;
    passkey: {
      challenge: string; // base64url
      attestation: unknown;
    };
  };
  wallet: {
    walletName: string;
    addressFormat: CreateBitcoinWalletParams["addressFormat"];
    path: string;
  };
};

type CreateSubOrganizationWithWalletResult = {
  subOrganizationId: string;
  rootUserId: string | null;
  walletId: string;
  addresses: string[];
  activityId: string;
};

/**
 * Email-only sub-org creation. Mirrors the passkey-flavor params
 * but the root user has neither authenticators nor pre-attached
 * API keys. Auth bootstraps later via OTP_AUTH:
 *   1. Client calls `/recovery/email/init` -- Hub initiates OTP.
 *   2. User receives code, returns it to the client.
 *   3. Client calls `/recovery/email/verify` with an ephemeral
 *      P-256 pubkey it generated locally.
 *   4. Hub forwards to OTP_AUTH; Turnkey HPKE-encrypts a 15-minute
 *      recovery API key to the ephemeral pubkey.
 *   5. Client decrypts, stamps CREATE_API_KEYS_V2 to register its
 *      IndexedDB session key as the user's permanent credential.
 *
 * The Hub never sees a long-lived API key for the user.
 */
type CreateSubOrganizationWithEmailWalletParams = {
  subOrganizationName: string;
  rootUser: {
    userName: string;
    userEmail?: string;
  };
  wallet: {
    walletName: string;
    addressFormat: CreateBitcoinWalletParams["addressFormat"];
    path: string;
  };
};

type CreateSubOrganizationWithEmailWalletResult =
  CreateSubOrganizationWithWalletResult;

export type WalletAuthCurveType =
  | "API_KEY_CURVE_SECP256K1"
  | "API_KEY_CURVE_ED25519";

export type CreateSubOrganizationWithWalletApiKeyParams = {
  subOrganizationName: string;
  rootUser: {
    userName: string;
    apiKeyName: string;
    publicKey: string;
    curveType: WalletAuthCurveType;
  };
  wallet: {
    walletName: string;
    addressFormat: CreateBitcoinWalletParams["addressFormat"];
    path: string;
  };
};

type CreateSubOrganizationWithWalletApiKeyResult =
  CreateSubOrganizationWithWalletResult;

type CreateApiKeyForUserParams = {
  organizationId: string;
  userId: string;
  apiKeyName: string;
  publicKey: string; // compressed P-256 public key hex
  curveType: "API_KEY_CURVE_P256";
  expirationSeconds?: string;
};

export type GetWalletAccountsParams = {
  walletId: string;
};

export type WalletAccount = {
  walletAccountId: string;
  walletId: string;
  address: string;
  publicKey?: string;
};

function nowMs() {
  return Date.now().toString();
}

export class TurnkeyService {
  private client: TurnkeyClient;
  private organizationId: string;

  constructor(params: {
    baseUrl: string;
    organizationId: string;
    apiPublicKey: string;
    apiPrivateKey: string;
  }) {
    const stamper = new ApiKeyStamper({
      apiPublicKey: params.apiPublicKey,
      apiPrivateKey: params.apiPrivateKey
    });

    this.client = new TurnkeyClient({ baseUrl: params.baseUrl }, stamper);
    this.organizationId = params.organizationId;
  }

  async ping() {
    return await this.client.getWhoami({ organizationId: this.organizationId });
  }

  private settleActivity(
    activityId: string,
    organizationId?: string,
    initial?: TurnkeyActivityLike
  ) {
    return waitForActivity({
      activityId,
      organizationId: organizationId ?? initial?.organizationId ?? this.organizationId,
      initial,
      getActivity: async ({ activityId: id, organizationId: orgId }) => {
        const res = await this.client.getActivity({
          organizationId: orgId,
          activityId: id
        });
        return res.activity;
      }
    });
  }

  private async pollActivity(
    activityId: string,
    organizationId?: string,
    initial?: TurnkeyActivityLike
  ): Promise<any> {
    const { activity } = await this.settleActivity(
      activityId,
      organizationId,
      initial
    );
    return activity;
  }

  async createBitcoinWallet(
    params: CreateBitcoinWalletParams
  ): Promise<CreateBitcoinWalletResult> {
    const res = await this.client.createWallet({
      type: "ACTIVITY_TYPE_CREATE_WALLET",
      timestampMs: nowMs(),
      organizationId: this.organizationId,
      parameters: {
        walletName: params.walletName,
        mnemonicLength: 12,
        accounts: [
          {
            curve: "CURVE_SECP256K1",
            pathFormat: "PATH_FORMAT_BIP32",
            path: params.path,
            addressFormat: params.addressFormat
          }
        ]
      }
    });

    const activityId = res.activity.id;
    const activity = await this.pollActivity(activityId, undefined, res.activity);

    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey createWallet did not complete: ${activityId}`);
    }

    const walletId = activity.result.createWalletResult?.walletId;
    const addresses = activity.result.createWalletResult?.addresses ?? [];
    if (!walletId) {
      throw new Error("Turnkey createWallet did not return walletId");
    }

    return { walletId, addresses, activityId };
  }

  /**
   * Create a sub-organization with a root passkey user and an initial wallet.
   * This aligns with Turnkey's "sub-org as wallet" embedded wallet model.
   */
  async createSubOrganizationWithWallet(
    params: CreateSubOrganizationWithWalletParams
  ): Promise<CreateSubOrganizationWithWalletResult> {
    const res = await (this.client as any).createSubOrganization({
      type: "ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V4",
      timestampMs: nowMs(),
      organizationId: this.organizationId,
      parameters: {
        subOrganizationName: params.subOrganizationName,
        rootUsers: [
          {
            userName: params.rootUser.userName,
            ...(params.rootUser.userEmail ? { userEmail: params.rootUser.userEmail } : {}),
            apiKeys: [],
            authenticators: [
              {
                authenticatorName: "Passkey",
                challenge: params.rootUser.passkey.challenge,
                attestation: params.rootUser.passkey.attestation
              }
            ]
          }
        ],
        rootQuorumThreshold: 1,
        wallet: {
          walletName: params.wallet.walletName,
          accounts: [
            {
              curve: "CURVE_SECP256K1",
              pathFormat: "PATH_FORMAT_BIP32",
              path: params.wallet.path,
              addressFormat: params.wallet.addressFormat
            }
          ]
        }
      }
    });

    const activityId = res.activity.id;
    const activity = await this.pollActivity(activityId, undefined, res.activity);
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey createSubOrganization did not complete: ${activityId}`);
    }

    const result =
      (activity.result as any).createSubOrganizationResultV4 ??
      (activity.result as any).createSubOrganizationResultV5 ??
      (activity.result as any).createSubOrganizationResultV6 ??
      (activity.result as any).createSubOrganizationResultV7 ??
      null;

    if (!result?.subOrganizationId) {
      throw new Error("Turnkey createSubOrganization did not return subOrganizationId");
    }
    const walletId = result.wallet?.walletId;
    const addresses = result.wallet?.addresses ?? [];
    if (!walletId) throw new Error("Turnkey createSubOrganization did not return walletId");

    const rootUserId = Array.isArray(result.rootUserIds) ? (result.rootUserIds[0] ?? null) : null;

    return {
      subOrganizationId: result.subOrganizationId,
      rootUserId,
      walletId,
      addresses,
      activityId
    };
  }

  /**
   * Create a sub-organization with a root *email-only* user and an
   * initial wallet. The root user has no authenticators and no
   * API keys; the only way to act as them is via Turnkey's
   * `OTP_AUTH` flow (Hub-initiated, email-delivered code,
   * client-decrypted credential bundle).
   *
   * This intentionally mirrors `createSubOrganizationWithWallet`
   * minus the `authenticators` field on the root user. We keep the
   * same `CREATE_SUB_ORGANIZATION_V4` activity type so we don't
   * have to maintain two slightly-different code paths for the
   * activity polling logic.
   */
  async createSubOrganizationWithEmailWallet(
    params: CreateSubOrganizationWithEmailWalletParams,
  ): Promise<CreateSubOrganizationWithEmailWalletResult> {
    const res = await (this.client as any).createSubOrganization({
      type: "ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V4",
      timestampMs: nowMs(),
      organizationId: this.organizationId,
      parameters: {
        subOrganizationName: params.subOrganizationName,
        rootUsers: [
          {
            userName: params.rootUser.userName,
            ...(params.rootUser.userEmail ? { userEmail: params.rootUser.userEmail } : {}),
            apiKeys: [],
            authenticators: [],
          },
        ],
        rootQuorumThreshold: 1,
        wallet: {
          walletName: params.wallet.walletName,
          accounts: [
            {
              curve: "CURVE_SECP256K1",
              pathFormat: "PATH_FORMAT_BIP32",
              path: params.wallet.path,
              addressFormat: params.wallet.addressFormat,
            },
          ],
        },
      },
    });

    const activityId = res.activity.id;
    const activity = await this.pollActivity(activityId, undefined, res.activity);
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(
        `Turnkey createSubOrganization (email) did not complete: ${activityId}`,
      );
    }

    const result =
      (activity.result as any).createSubOrganizationResultV4 ??
      (activity.result as any).createSubOrganizationResultV5 ??
      (activity.result as any).createSubOrganizationResultV6 ??
      (activity.result as any).createSubOrganizationResultV7 ??
      null;
    if (!result?.subOrganizationId) {
      throw new Error(
        "Turnkey createSubOrganization (email) did not return subOrganizationId",
      );
    }
    const walletId = result.wallet?.walletId;
    const addresses = result.wallet?.addresses ?? [];
    if (!walletId) {
      throw new Error(
        "Turnkey createSubOrganization (email) did not return walletId",
      );
    }
    const rootUserId = Array.isArray(result.rootUserIds)
      ? result.rootUserIds[0] ?? null
      : null;

    return {
      subOrganizationId: result.subOrganizationId,
      rootUserId,
      walletId,
      addresses,
      activityId,
    };
  }

  /**
   * Create a sub-organization with a root user authenticated by an external
   * Ethereum (secp256k1) or Solana (ed25519) wallet API key. No email address
   * or WebAuthn authenticator is required; subsequent sessions are stamped
   * by the external wallet via SIWE / SIWS.
   */
  async createSubOrganizationWithWalletApiKey(
    params: CreateSubOrganizationWithWalletApiKeyParams,
  ): Promise<CreateSubOrganizationWithWalletApiKeyResult> {
    const res = await (this.client as any).createSubOrganization({
      type: "ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V4",
      timestampMs: nowMs(),
      organizationId: this.organizationId,
      parameters: {
        subOrganizationName: params.subOrganizationName,
        rootUsers: [
          {
            userName: params.rootUser.userName,
            apiKeys: [
              {
                apiKeyName: params.rootUser.apiKeyName,
                publicKey: params.rootUser.publicKey,
                curveType: params.rootUser.curveType,
              },
            ],
            authenticators: [],
          },
        ],
        rootQuorumThreshold: 1,
        wallet: {
          walletName: params.wallet.walletName,
          accounts: [
            {
              curve: "CURVE_SECP256K1",
              pathFormat: "PATH_FORMAT_BIP32",
              path: params.wallet.path,
              addressFormat: params.wallet.addressFormat,
            },
          ],
        },
      },
    });

    const activityId = res.activity.id;
    const activity = await this.pollActivity(activityId, undefined, res.activity);
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(
        `Turnkey createSubOrganization (wallet) did not complete: ${activityId}`,
      );
    }

    const result =
      (activity.result as any).createSubOrganizationResultV4 ??
      (activity.result as any).createSubOrganizationResultV5 ??
      (activity.result as any).createSubOrganizationResultV6 ??
      (activity.result as any).createSubOrganizationResultV7 ??
      null;
    if (!result?.subOrganizationId) {
      throw new Error(
        "Turnkey createSubOrganization (wallet) did not return subOrganizationId",
      );
    }
    const walletId = result.wallet?.walletId;
    const addresses = result.wallet?.addresses ?? [];
    if (!walletId) {
      throw new Error(
        "Turnkey createSubOrganization (wallet) did not return walletId",
      );
    }
    const rootUserId = Array.isArray(result.rootUserIds)
      ? result.rootUserIds[0] ?? null
      : null;

    return {
      subOrganizationId: result.subOrganizationId,
      rootUserId,
      walletId,
      addresses,
      activityId,
    };
  }

  /**
   * Social login sign-up: a sub-organization whose root user's only
   * credential is an OIDC identity (`oauthProviders`), plus the wallet.
   * Turnkey verifies `oidcToken` in the enclave and stores its
   * `iss` / `sub` / `aud` as the identity; the token itself is not kept.
   * No API key, no authenticator: every later session comes through
   * OAUTH_LOGIN, stamped by the Hub's parent key, which can open a session
   * for the user but never sign for them.
   *
   * V7 is the first CREATE_SUB_ORGANIZATION shape whose root user params
   * carry `oauthProviders`; the result is read from whichever versioned
   * result Turnkey answers with, as the V4 path does.
   */
  async createSubOrganizationWithOAuthWallet(params: {
    subOrganizationName: string;
    rootUser: { userName: string; userEmail?: string };
    provider: { providerName: string; oidcToken: string };
    wallet: {
      walletName: string;
      addressFormat: CreateBitcoinWalletParams["addressFormat"];
      path: string;
    };
  }): Promise<CreateSubOrganizationWithWalletResult> {
    const res = await (this.client as any).createSubOrganization({
      type: "ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V7",
      timestampMs: nowMs(),
      organizationId: this.organizationId,
      parameters: {
        subOrganizationName: params.subOrganizationName,
        rootUsers: [
          {
            userName: params.rootUser.userName,
            ...(params.rootUser.userEmail ? { userEmail: params.rootUser.userEmail } : {}),
            apiKeys: [],
            authenticators: [],
            oauthProviders: [
              {
                providerName: params.provider.providerName,
                oidcToken: params.provider.oidcToken,
              },
            ],
          },
        ],
        rootQuorumThreshold: 1,
        wallet: {
          walletName: params.wallet.walletName,
          accounts: [
            {
              curve: "CURVE_SECP256K1",
              pathFormat: "PATH_FORMAT_BIP32",
              path: params.wallet.path,
              addressFormat: params.wallet.addressFormat,
            },
          ],
        },
      },
    });

    const activityId = res.activity.id;
    const activity = await this.pollActivity(activityId, undefined, res.activity);
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey createSubOrganization (oauth) did not complete: ${activityId}`);
    }
    const result =
      (activity.result as any).createSubOrganizationResultV7 ??
      (activity.result as any).createSubOrganizationResultV6 ??
      (activity.result as any).createSubOrganizationResultV5 ??
      (activity.result as any).createSubOrganizationResultV4 ??
      null;
    if (!result?.subOrganizationId) {
      throw new Error("Turnkey createSubOrganization (oauth) did not return subOrganizationId");
    }
    const walletId = result.wallet?.walletId;
    const addresses = result.wallet?.addresses ?? [];
    if (!walletId) throw new Error("Turnkey createSubOrganization (oauth) did not return walletId");
    const rootUserId = Array.isArray(result.rootUserIds) ? (result.rootUserIds[0] ?? null) : null;
    return { subOrganizationId: result.subOrganizationId, rootUserId, walletId, addresses, activityId };
  }

  /**
   * Social login sign-in: register `publicKey` (the browser's compressed
   * P-256 session key) as a login API key on the user's sub-organization,
   * on the strength of an OIDC token whose `nonce` is sha256(publicKey).
   * Stamped by the Hub's parent key. The returned session JWT is Turnkey's
   * own; our clients hold the private half of `publicKey`, which is all
   * they need to stamp activities, so it is passed back only for
   * diagnostics.
   */
  async oauthLogin(params: {
    organizationId: string;
    oidcToken: string;
    publicKey: string;
    expirationSeconds: string;
    invalidateExisting?: boolean;
  }): Promise<{ session: string | null; activityId: string }> {
    const res = await (this.client as any).oauthLogin({
      type: "ACTIVITY_TYPE_OAUTH_LOGIN",
      timestampMs: nowMs(),
      organizationId: params.organizationId,
      parameters: {
        oidcToken: params.oidcToken,
        publicKey: params.publicKey,
        expirationSeconds: params.expirationSeconds,
        ...(params.invalidateExisting !== undefined ? { invalidateExisting: params.invalidateExisting } : {}),
      },
    });
    const activityId = res.activity.id;
    const activity = await this.pollActivity(activityId, params.organizationId, res.activity);
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey oauthLogin did not complete: ${activityId}`);
    }
    const session = (activity.result as any)?.oauthLoginResult?.session;
    return { session: typeof session === "string" ? session : null, activityId };
  }

  /**
   * Sub-organizations under the Hub's parent org whose registered OAuth
   * provider matches the token's `iss` / `sub` / `aud`. The Hub's own
   * `user_identities` is the primary index; this is the belt-and-braces
   * lookup that backfills it when a row is missing.
   */
  async getSubOrgIdsByOidcToken(params: { oidcToken: string }): Promise<string[]> {
    const res = await (this.client as any).getSubOrgIds({
      organizationId: this.organizationId,
      filterType: "OIDC_TOKEN",
      filterValue: params.oidcToken,
    });
    return Array.isArray(res?.organizationIds) ? res.organizationIds : [];
  }

  async createApiKeyForUser(params: CreateApiKeyForUserParams): Promise<{ apiKeyIds: string[]; activityId: string }> {
    const res = await (this.client as any).createApiKeys({
      type: "ACTIVITY_TYPE_CREATE_API_KEYS_V2",
      timestampMs: nowMs(),
      organizationId: params.organizationId,
      parameters: {
        userId: params.userId,
        apiKeys: [
          {
            apiKeyName: params.apiKeyName,
            publicKey: params.publicKey,
            curveType: params.curveType,
            ...(params.expirationSeconds ? { expirationSeconds: params.expirationSeconds } : {})
          }
        ]
      }
    });

    const activityId = res.activity.id;
    const activity = await this.pollActivity(
      activityId,
      params.organizationId,
      res.activity
    );
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey createApiKeys did not complete: ${activityId}`);
    }
    const apiKeyIds = (activity.result as any)?.createApiKeysResult?.apiKeyIds ?? [];
    return { apiKeyIds, activityId };
  }

  /**
   * @deprecated Legacy INIT_OTP_AUTH. Turnkey shuts this activity down
   * on 2027-01-16. `/recovery/email/start` still calls it for external
   * clients. New code uses {@link initOtp} (INIT_OTP_V3).
   *
   * Phase 1.10 -- begin an email-OTP recovery for the given user.
   * Turnkey hosts the email infrastructure and templates; we just
   * point them at the right (orgId, userId, email) and they send the
   * code. Returns an `otpId` the caller persists against its
   * `recovery_challenges` row so the matching OTP_AUTH later can
   * resolve back to the right activity.
   *
   * `contact` is the email address the OTP is sent to. Turnkey
   * cross-checks this against the user's stored `userEmail` and
   * rejects if they don't match -- we forward `body.userEmail` at
   * sign-up specifically so this check passes during recovery.
   */
  async initOtpAuth(params: {
    organizationId: string;
    userId: string;
    contact: string;
    userIdentifier: string;
    emailCustomization?: Record<string, unknown>;
  }): Promise<{
    otpId: string;
    activityId: string;
    submitElapsedMs: number;
    pollElapsedMs: number;
    pollAttempts: number;
  }> {
    const submitStartedAt = Date.now();
    const res = await (this.client as any).initOtpAuth({
      type: "ACTIVITY_TYPE_INIT_OTP_AUTH",
      timestampMs: nowMs(),
      organizationId: params.organizationId,
      parameters: {
        otpType: "OTP_TYPE_EMAIL",
        contact: params.contact,
        userId: params.userId,
        userIdentifier: params.userIdentifier,
        ...(params.emailCustomization
          ? { emailCustomization: params.emailCustomization }
          : {})
      }
    });
    const submitElapsedMs = Date.now() - submitStartedAt;

    const activityId = res.activity.id;
    const pollStartedAt = Date.now();
    const { activity, pollAttempts } = await this.settleActivity(
      activityId,
      params.organizationId,
      res.activity
    );
    const pollElapsedMs = Date.now() - pollStartedAt;
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey initOtpAuth did not complete: ${activityId}`);
    }
    const otpId = extractOtpId(activity);
    if (!otpId) throw new Error("Turnkey initOtpAuth did not return otpId");
    return { otpId, activityId, submitElapsedMs, pollElapsedMs, pollAttempts };
  }

  /**
   * @deprecated Legacy OTP_AUTH. Takes a plaintext code and returns a
   * credential bundle. Turnkey shuts this activity down on 2027-01-16.
   * New code uses {@link verifyOtp} then {@link otpLogin}.
   *
   * Phase 1.10 -- exchange an OTP code (from the user's email inbox)
   * for an HPKE-encrypted credential bundle that grants the client a
   * short-lived API key. The browser HPKE-decrypts the bundle using
   * the private half of `targetPublicKey` and then uses the recovered
   * key to stamp `CREATE_AUTHENTICATORS` against the sub-org,
   * attaching a fresh passkey.
   *
   * `targetPublicKey` is the *raw* P-256 public key the client wants
   * the recovery key issued under (65-byte hex, 0x04-prefixed
   * uncompressed). Generate this client-side, never expose the
   * private half.
   *
   * If the OTP is wrong or expired Turnkey returns an
   * `ACTIVITY_STATUS_FAILED` activity which we surface as a generic
   * error -- the caller is responsible for incrementing `attempts`
   * on the recovery_challenges row.
   */
  async otpAuth(params: {
    organizationId: string;
    otpId: string;
    otpCode: string;
    targetPublicKey: string;
    apiKeyName: string;
    expirationSeconds: string;
  }): Promise<{ credentialBundle: string; apiKeyId: string; activityId: string }> {
    const res = await (this.client as any).otpAuth({
      type: "ACTIVITY_TYPE_OTP_AUTH",
      timestampMs: nowMs(),
      organizationId: params.organizationId,
      parameters: {
        otpId: params.otpId,
        otpCode: params.otpCode,
        targetPublicKey: params.targetPublicKey,
        apiKeyName: params.apiKeyName,
        expirationSeconds: params.expirationSeconds
      }
    });

    const activityId = res.activity.id;
    const activity = await this.pollActivity(
      activityId,
      params.organizationId,
      res.activity
    );
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey otpAuth did not complete: ${activityId}`);
    }
    const result = (activity.result as any)?.otpAuthResult;
    const credentialBundle = result?.credentialBundle;
    const apiKeyId = result?.apiKeyId;
    if (!credentialBundle || !apiKeyId) {
      throw new Error("Turnkey otpAuth did not return credentialBundle/apiKeyId");
    }
    return { credentialBundle, apiKeyId, activityId };
  }

  /**
   * INIT_OTP_V3 under the parent org: emails a code to any address,
   * whether or not a sub-org exists for it yet. The code never reaches
   * the Hub -- the client encrypts it to `otpEncryptionTargetBundle`
   * (`encryptOtpCodeToBundle` in `@turnkey/crypto`) for VERIFY_OTP_V2.
   */
  async initOtp(params: {
    contact: string;
    userIdentifier: string;
    appName: string;
    expirationSeconds: string;
    emailCustomization?: Record<string, unknown>;
    sendFromEmailAddress?: string;
    sendFromEmailSenderName?: string;
    replyToEmailAddress?: string;
  }): Promise<{ otpId: string; otpEncryptionTargetBundle: string; activityId: string }> {
    const res = await (this.client as any).initOtp({
      type: "ACTIVITY_TYPE_INIT_OTP_V3",
      timestampMs: nowMs(),
      organizationId: this.organizationId,
      parameters: { otpType: "OTP_TYPE_EMAIL", otpLength: 6, alphanumeric: false, ...params }
    });
    const activityId = res.activity.id;
    const activity = await this.pollActivity(activityId, undefined, res.activity);
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey initOtp did not complete: ${activityId}`);
    }
    const result = (activity.result as any)?.initOtpResultV2;
    if (!result?.otpId || !result?.otpEncryptionTargetBundle) {
      throw new Error("Turnkey initOtp did not return otpId/otpEncryptionTargetBundle");
    }
    return { otpId: result.otpId, otpEncryptionTargetBundle: result.otpEncryptionTargetBundle, activityId };
  }

  /**
   * VERIFY_OTP_V2 under the parent org. Turnkey's enclave decrypts the
   * client's bundle, checks the code, and returns a verification token
   * bound to the public key inside the bundle, so OTP_LOGIN_V2 with it
   * needs that key's signature. A wrong or expired code fails the
   * activity (or the request), which the caller counts as an attempt.
   */
  async verifyOtp(params: {
    otpId: string;
    encryptedOtpBundle: string;
    expirationSeconds: string;
  }): Promise<{ verificationToken: string; activityId: string }> {
    const res = await (this.client as any).verifyOtp({
      type: "ACTIVITY_TYPE_VERIFY_OTP_V2",
      timestampMs: nowMs(),
      organizationId: this.organizationId,
      parameters: params
    });
    const activityId = res.activity.id;
    const activity = await this.pollActivity(activityId, undefined, res.activity);
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey verifyOtp did not complete: ${activityId}`);
    }
    const verificationToken = (activity.result as any)?.verifyOtpResult?.verificationToken;
    if (!verificationToken) throw new Error("Turnkey verifyOtp did not return verificationToken");
    return { verificationToken, activityId };
  }

  /**
   * OTP_LOGIN_V2 in the user's sub-org: registers the client's public key
   * as a session key for the sub-org user whose contact the token
   * verified. `clientSignature` is the token-bound key's signature over
   * the token id and that public key; the Hub only relays it.
   */
  async otpLogin(params: {
    organizationId: string;
    verificationToken: string;
    publicKey: string;
    clientSignature: { scheme: string; publicKey: string; message: string; signature: string };
    expirationSeconds: string;
  }): Promise<{ session: string; activityId: string }> {
    const { organizationId, ...parameters } = params;
    const res = await (this.client as any).otpLogin({
      type: "ACTIVITY_TYPE_OTP_LOGIN_V2",
      timestampMs: nowMs(),
      organizationId,
      parameters
    });
    const activityId = res.activity.id;
    const activity = await this.pollActivity(activityId, organizationId, res.activity);
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey otpLogin did not complete: ${activityId}`);
    }
    const session = (activity.result as any)?.otpLoginResult?.session;
    if (!session) throw new Error("Turnkey otpLogin did not return session");
    return { session, activityId };
  }

  async getWalletAccounts(params: GetWalletAccountsParams): Promise<{ accounts: WalletAccount[] }> {
    const res = await this.client.getWalletAccounts({
      organizationId: this.organizationId,
      walletId: params.walletId,
      includeWalletDetails: false
    } as any);

    return { accounts: (res as any).accounts ?? [] };
  }

  async getWalletsForOrganization(params: {
    organizationId: string;
  }): Promise<{ wallets: { walletId: string }[] }> {
    const res = await this.client.getWallets({ organizationId: params.organizationId } as any);
    return { wallets: (res as any).wallets ?? [] };
  }

  /**
   * Set the sub-org root user's email after the inbox has been proved.
   * Legacy INIT_OTP_AUTH sends only to this address. An empty string
   * clears it. Parent-org credentials stamp the sub-org activity.
   */
  async updateUserEmail(params: {
    organizationId: string;
    userId: string;
    userEmail: string;
  }): Promise<{ activityId: string }> {
    const res = await (this.client as any).updateUserEmail({
      type: "ACTIVITY_TYPE_UPDATE_USER_EMAIL",
      timestampMs: nowMs(),
      organizationId: params.organizationId,
      parameters: {
        userId: params.userId,
        userEmail: params.userEmail
      }
    });
    const activityId = res.activity.id;
    const { activity } = await this.settleActivity(activityId, params.organizationId, res.activity);
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(`Turnkey updateUserEmail did not complete: ${activityId}`);
    }
    return { activityId };
  }

  async getWalletAccountsForOrganization(params: {
    organizationId: string;
    walletId: string;
  }): Promise<{ accounts: WalletAccount[] }> {
    const res = await this.client.getWalletAccounts({
      organizationId: params.organizationId,
      walletId: params.walletId,
      includeWalletDetails: false
    } as any);
    return { accounts: (res as any).accounts ?? [] };
  }
}
