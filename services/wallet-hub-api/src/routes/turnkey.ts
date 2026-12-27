import type { FastifyPluginAsync, preHandlerHookHandler } from "fastify";
import { Type } from "@sinclair/typebox";
import { withDbTransaction } from "../db/tx.js";
import { getDbPool } from "../db/pool.js";
import { getTurnkeyClient } from "../turnkey/store.js";
import {
  findWalletAuthResourceByAddress,
  getTurnkeyResourceByIdForApp,
  insertTurnkeyResource,
  listTurnkeyResourcesForUserForApp,
  lockEmailWallets,
  markIdempotencyFailed,
  markIdempotencySucceeded,
  pinVerifiedEmail,
  type TurnkeyResourceRow
} from "../db/queries.js";
import {
  getOrCreateUserByExternalId,
  getUserByExternalId,
  userHasCredentials
} from "../db/apps.js";
import {
  activateConfirmedRecoveryEmail,
  consumeReservedCreateProof,
  findCreateProof,
  recordReservedCreateWallet,
  releaseCreateProof,
  recordProvedRecoveryEmail,
  reserveCreateProof,
  setPendingRecoveryEmail,
  type CreatedWalletRecord
} from "../db/recoveryEmail.js";
import { hashEmailForRateLimit } from "../db/recovery.js";
import { claimEmailIdentity, setVerifiedPrimaryEmail } from "../db/identities.js";
import { resolveExistingSignInWallet } from "../recovery/signInWallet.js";
import {
  computeRequestHash,
  consumeIdempotencyKey
} from "../idempotency/idempotency.js";
import { auditEvent } from "../audit/audit.js";
import { findTurnkeyWalletAccount } from "../turnkey/walletAccountVerification.js";
import { verifyWalletAuthProof } from "../turnkey/walletAuthProof.js";
import { isTurnkeyInvalidRequest } from "../turnkey/clientError.js";

function createdWalletFromProof(value: unknown): CreatedWalletRecord | null {
  if (!value || typeof value !== "object") return null;
  const row = value as CreatedWalletRecord;
  if (!row.subOrganizationId || !row.walletId || !Array.isArray(row.addresses)) return null;
  return row;
}

const CreateWalletBody = Type.Object({
  externalUserId: Type.String({ minLength: 1 }),
  walletName: Type.Optional(Type.String({ minLength: 1 })),
  addressFormat: Type.Optional(Type.String({ minLength: 1 })),
  derivationPath: Type.Optional(Type.String({ minLength: 1 })),
  // Phase 1.10: recovery email captured at sign-up. Stored in the
  // sub-org so future OTP recovery flows know where to send the code.
  userEmail: Type.Optional(Type.String({ format: "email" })),
});

const CreatePasskeyWalletBody = Type.Object({
  externalUserId: Type.String({ minLength: 1 }),
  walletName: Type.Optional(Type.String({ minLength: 1 })),
  addressFormat: Type.Optional(Type.String({ minLength: 1 })),
  derivationPath: Type.Optional(Type.String({ minLength: 1 })),
  userEmail: Type.Optional(Type.String({ format: "email" })),
  confirmationId: Type.Optional(Type.String({ format: "uuid" })),
  passkey: Type.Object({
    challenge: Type.String({ minLength: 1 }), // base64url
    attestation: Type.Unknown()
  })
});

// Email-only sub-org wallet. The root user is created without any
// authenticators or API keys; bootstrap happens later via the
// `/recovery/email/{init,verify}` flow which mints a 15-minute API
// key the client decrypts and uses to register a permanent
// IndexedDB-stored credential.
const CreateEmailWalletBody = Type.Object({
  externalUserId: Type.String({ minLength: 1 }),
  // userEmail is REQUIRED here -- you can't recover an email wallet
  // if we don't know which inbox to send the OTP to.
  userEmail: Type.String({ format: "email", minLength: 3 }),
  confirmationId: Type.Optional(Type.String({ format: "uuid" })),
  walletName: Type.Optional(Type.String({ minLength: 1 })),
  addressFormat: Type.Optional(Type.String({ minLength: 1 })),
  derivationPath: Type.Optional(Type.String({ minLength: 1 })),
});

// External-wallet-authenticated sub-org wallet (SIWE / SIWS). The root user
// has no passkey and no email; its only credential is the external Ethereum
// (secp256k1) or Solana (ed25519) wallet's public key registered as a Turnkey
// API key.
const CreateWalletAuthWalletBody = Type.Object({
  externalUserId: Type.String({ minLength: 1 }),
  label: Type.Optional(Type.String({ minLength: 1 })),
  walletName: Type.Optional(Type.String({ minLength: 1 })),
  addressFormat: Type.Optional(Type.String({ minLength: 1 })),
  derivationPath: Type.Optional(Type.String({ minLength: 1 })),
  publicKey: Type.String({ minLength: 64, pattern: "^(0x)?[0-9a-fA-F]{64,130}$" }),
  curveType: Type.Union([
    Type.Literal("API_KEY_CURVE_SECP256K1"),
    Type.Literal("API_KEY_CURVE_ED25519"),
  ]),
  walletChain: Type.Union([
    Type.Literal("ethereum"),
    Type.Literal("solana"),
  ]),
  walletAddress: Type.String({ minLength: 1 }),
  // Possession proof: the connect message the wallet signed and its
  // signature. Optional in the schema only so pre-0.10.4 clients can still
  // resolve an existing wallet; creating one always requires them.
  connectMessage: Type.Optional(Type.String({ minLength: 1, maxLength: 512 })),
  signature: Type.Optional(
    Type.String({ pattern: "^(0x)?[0-9a-fA-F]{128,130}$" }),
  ),
});

const ImportPasskeyWalletBody = Type.Object({
  externalUserId: Type.String({ minLength: 1 }),
  organizationId: Type.String({ minLength: 1 }),
  defaultAddress: Type.String({ minLength: 1 }),
  defaultPublicKeyHex: Type.String({ minLength: 64 }),
  label: Type.Optional(Type.String({ minLength: 1 })),
  authMethod: Type.Optional(Type.Union([Type.Literal("passkey"), Type.Literal("email")])),
  derivationPath: Type.Optional(Type.String({ minLength: 1 })),
  addressFormat: Type.Optional(Type.String({ minLength: 1 }))
});

const CreateWalletResponse = Type.Object({
  resourceId: Type.String(),
  userId: Type.String(),
  externalUserId: Type.String(),
  organizationId: Type.String(),
  walletId: Type.String(),
  addresses: Type.Array(Type.String()),
  defaultAddress: Type.Union([Type.String(), Type.Null()]),
  defaultPublicKeyHex: Type.Union([Type.String(), Type.Null()]),
  activityId: Type.String()
});

const ImportPasskeyWalletResponse = Type.Object({
  resourceId: Type.String(),
  userId: Type.String(),
  externalUserId: Type.String(),
  organizationId: Type.String(),
  defaultAddress: Type.String(),
  defaultPublicKeyHex: Type.String()
});

const GetWalletResponse = Type.Object({
  id: Type.String(),
  userId: Type.Union([Type.String(), Type.Null()]),
  externalUserId: Type.Union([Type.String(), Type.Null()]),
  organizationId: Type.String(),
  turnkeyRootUserId: Type.Union([Type.String(), Type.Null()]),
  walletId: Type.Union([Type.String(), Type.Null()]),
  defaultAddress: Type.Union([Type.String(), Type.Null()]),
  defaultPublicKeyHex: Type.Union([Type.String(), Type.Null()]),
  defaultAddressFormat: Type.Union([Type.String(), Type.Null()]),
  defaultDerivationPath: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
  /**
   * @deprecated Server-side signing is gone; this field is always
   *             true only for legacy parent-org rows that pre-date
   *             the migration. New clients should branch on
   *             {@link authMethod} instead.
   */
  isCustodial: Type.Boolean(),
  /**
   * Discriminator the recovery + session bootstrap flows pivot on.
   *   - "passkey": sub-org with WebAuthn authenticators registered.
   *   - "email":   sub-org with API keys only; requires OTP per
   *                session bootstrap.
   *   - "oauth":   sub-org whose root user is an OIDC identity (Google,
   *                Apple); sessions open through OAUTH_LOGIN
   *                (routes/authOAuth.ts).
   *   - null:      legacy parent-org row from the deprecated
   *                custodial model.
   */
  authMethod: Type.Union([
    Type.Literal("passkey"),
    Type.Literal("email"),
    Type.Literal("oauth"),
    Type.Literal("wallet"),
    Type.Null()
  ])
});

const ListWalletsResponse = Type.Object({
  externalUserId: Type.String(),
  userId: Type.Union([Type.String(), Type.Null()]),
  wallets: Type.Array(GetWalletResponse)
});

function isPostgresUniqueViolation(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    if ((current as { code?: unknown }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function walletAuthWalletResponse(params: {
  resource: TurnkeyResourceRow;
  userId: string;
  externalUserId: string;
  activityId?: string;
  addresses?: string[];
}) {
  const defaultAddress = params.resource.default_address ?? null;
  return {
    resourceId: params.resource.id,
    userId: params.userId,
    externalUserId: params.externalUserId,
    organizationId: params.resource.organization_id,
    walletId: params.resource.wallet_id ?? "",
    addresses: params.addresses ?? (defaultAddress ? [defaultAddress] : []),
    defaultAddress,
    defaultPublicKeyHex: params.resource.default_public_key_hex ?? null,
    activityId: params.activityId ?? "",
  };
}

export const registerTurnkeyRoutes: FastifyPluginAsync = async (server) => {
  server.post(
    "/turnkey/passkey-wallets/import",
    {
      preHandler: [
        server.enforceSessionForRoute("turnkey.passkey-wallets.import"),
        server.requireSessionForExistingUser
      ],
      schema: {
        summary: "Register an existing passkey wallet metadata row for this Hub app",
        tags: ["turnkey"],
        body: ImportPasskeyWalletBody,
        response: { 200: ImportPasskeyWalletResponse }
      }
    },
    async (request, reply) => {
      const appId = request.app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");

      const body = request.body as any;
      const externalUserId = String(body.externalUserId);
      const organizationId = String(body.organizationId);
      const defaultAddress = String(body.defaultAddress);
      const defaultPublicKeyHex = String(body.defaultPublicKeyHex);
      const db = getDbPool();

      // The Hub's API key can sign for parent-org wallets, so a parent-org
      // row must never be caller-creatable.
      if (organizationId === server.config.TURNKEY_ORGANIZATION_ID) {
        return reply.badRequest("Cannot import a wallet from the Hub's root organization");
      }
      let verified: { walletId: string } | null;
      try {
        verified = await findTurnkeyWalletAccount(getTurnkeyClient(), {
          organizationId,
          address: defaultAddress,
          publicKeyHex: defaultPublicKeyHex
        });
      } catch (err: any) {
        request.log.warn(
          { organizationId, err: String(err?.message ?? err) },
          "turnkey.wallet.import.lookup_failed"
        );
        verified = null;
      }
      if (!verified) {
        return reply.badRequest(
          "defaultAddress/defaultPublicKeyHex is not a wallet account of this Turnkey sub-organization"
        );
      }

      const authMethod = body.authMethod === "email" ? "email" : "passkey";
      const response = await withDbTransaction(db, async (client) => {
        const user = await getOrCreateUserByExternalId(client, { appId, externalUserId });
        const resource = await insertTurnkeyResource(client, {
          appId,
          userId: user.id,
          organizationId,
          turnkeyRootUserId: null,
          walletId: verified.walletId,
          vaultId: null,
          keyId: null,
          policyId: null,
          defaultAddress,
          defaultPublicKeyHex,
          defaultAddressFormat: typeof body.addressFormat === "string" ? body.addressFormat : null,
          defaultDerivationPath: typeof body.derivationPath === "string" ? body.derivationPath : null,
          authMethod,
          keyVerified: true
        });

        await auditEvent({
          client,
          appId,
          requestId: request.id,
          userId: user.id,
          eventType: "turnkey.wallet.import",
          entityType: "turnkey_resource",
          entityId: resource.id,
          turnkeyActivityId: null,
          turnkeyRequestId: null,
          payloadJson: {
            mode: authMethod === "email" ? "email_metadata_import" : "passkey_metadata_import",
            organizationId,
            defaultAddress,
            label: body.label ?? null
          },
          outcome: "succeeded"
        });

        return {
          resourceId: resource.id,
          userId: user.id,
          externalUserId,
          organizationId,
          defaultAddress,
          defaultPublicKeyHex
        };
      });

      return response;
    }
  );

  server.post(
    "/turnkey/passkey-wallets",
    {
      preHandler: [
        server.enforceSessionForRoute("turnkey.passkey-wallets.create"),
        server.requireSessionForExistingUser
      ],
      schema: {
        summary: "Create a non-custodial embedded wallet (sub-org + passkey root user + wallet)",
        tags: ["turnkey"],
        body: CreatePasskeyWalletBody,
        response: { 200: CreateWalletResponse }
      }
    },
    async (request, reply) => {
      const appId = request.app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");

      const idempotencyKey = request.headers["idempotency-key"]?.toString();
      if (!idempotencyKey) return reply.badRequest("Missing Idempotency-Key header");

      const body = request.body as any;
      const route = "POST /v1/turnkey/passkey-wallets";
      const requestHash = computeRequestHash(body, request.headers["x-network"]);

      const db = getDbPool();
      const userEmail = (body as any).userEmail;
      const confirmationId = typeof (body as any).confirmationId === "string" ? (body as any).confirmationId : null;
      const provedEmail =
        typeof userEmail === "string" && userEmail.trim().length > 0 ? userEmail.trim().toLowerCase() : null;
      if (confirmationId) {
        if (!provedEmail) return reply.badRequest("Confirm this email before creating the wallet");
        const proof = await withDbTransaction(db, (client) =>
          findCreateProof(client, {
            appId,
            id: confirmationId,
            emailHash: hashEmailForRateLimit(provedEmail)
          })
        );
        if (!proof) return reply.badRequest("Confirm this email before creating the wallet");
      }

      const consumed = await withDbTransaction(db, async (client) => {
        const res = await consumeIdempotencyKey({
          client,
          appId,
          key: idempotencyKey,
          route,
          requestHash
        });

        if (res.kind !== "created") return res;
        const externalUserId = (body as any).externalUserId;
        const user = await getOrCreateUserByExternalId(client, { appId, externalUserId });
        return { ...res, userId: user.id };
      });

      if (consumed.kind === "replayed") return consumed.response;
      if (consumed.kind === "conflict") return reply.conflict(consumed.reason);
      if (consumed.kind === "in_progress") return reply.conflict(consumed.reason);
      if (consumed.kind === "failed") return reply.code(409).send({ message: consumed.reason, error: consumed.error });

      const userId = (consumed as { userId: string }).userId;
      const externalUserId = (body as any).externalUserId;
      let reservedProof = null as Awaited<ReturnType<typeof reserveCreateProof>>;
      if (confirmationId && provedEmail) {
        reservedProof = await withDbTransaction(db, (client) =>
          reserveCreateProof(client, {
            appId,
            id: confirmationId,
            emailHash: hashEmailForRateLimit(provedEmail)
          })
        );
        if (!reservedProof) {
          await withDbTransaction(db, (client) =>
            markIdempotencyFailed(client, consumed.row.id, { message: "Confirm this email before creating the wallet" })
          );
          return reply.conflict("This email confirmation is already being used");
        }
      }
      const walletName = (body as any).walletName ?? `arch-embedded-${userId.slice(0, 8)}-${Date.now().toString(36)}`;
      const networkHint = (request.headers["x-network"] as string)?.toLowerCase();
      const isMainnet = networkHint === "mainnet";
      const addressFormat = (body as any).addressFormat ??
        (isMainnet ? "ADDRESS_FORMAT_BITCOIN_MAINNET_P2TR" : "ADDRESS_FORMAT_BITCOIN_TESTNET_P2TR");
      const derivationPath = (body as any).derivationPath ??
        (isMainnet ? "m/86'/0'/0'/0/0" : "m/86'/1'/0'/0/0");

      await withDbTransaction(db, async (client) => {
        await auditEvent({
          client,
          appId,
          requestId: request.id,
          userId,
          eventType: "turnkey.wallet.create",
          entityType: "user",
          entityId: userId,
          turnkeyActivityId: null,
          turnkeyRequestId: null,
          payloadJson: {
            mode: "passkey_suborg",
            walletName,
            addressFormat,
            derivationPath
          },
          outcome: "requested"
        });
      });

      try {
        const turnkey = getTurnkeyClient();
        const resumed = createdWalletFromProof(reservedProof?.created_wallet);
        const created = resumed ?? await (turnkey as any).createSubOrganizationWithWallet({
          subOrganizationName: `arch-${appId}-${externalUserId}`,
          rootUser: {
            userName: String(externalUserId),
            ...(confirmationId && provedEmail ? { userEmail: provedEmail } : {}),
            passkey: {
              challenge: String((body as any).passkey.challenge),
              attestation: (body as any).passkey.attestation
            }
          },
          wallet: {
            walletName,
            addressFormat,
            path: derivationPath
          }
        });

        const defaultAddress = resumed?.defaultAddress ?? created.addresses[0] ?? null;
        let defaultPublicKeyHex: string | null = resumed?.defaultPublicKeyHex ?? null;
        if (!resumed) {
          try {
            const accountsRes = await (turnkey as any).getWalletAccountsForOrganization({
              organizationId: created.subOrganizationId,
              walletId: created.walletId
            });
            const accounts = Array.isArray(accountsRes?.accounts) ? accountsRes.accounts : [];
            const match = defaultAddress ? accounts.find((a: any) => a?.address === defaultAddress) : null;
            defaultPublicKeyHex = typeof match?.publicKey === "string" ? match.publicKey : null;
          } catch (e: any) {
            request.log.warn(
              { err: String(e?.message ?? e), orgId: created.subOrganizationId, walletId: created.walletId },
              "Failed to fetch Turnkey wallet accounts (suborg) for default public key"
            );
          }
          if (confirmationId) {
            await withDbTransaction(db, (client) =>
              recordReservedCreateWallet(client, {
                appId,
                id: confirmationId,
                wallet: {
                  subOrganizationId: created.subOrganizationId,
                  rootUserId: created.rootUserId ?? null,
                  walletId: created.walletId,
                  addresses: created.addresses,
                  activityId: created.activityId,
                  defaultAddress,
                  defaultPublicKeyHex
                }
              })
            );
          }
        }

        const response = await withDbTransaction(db, async (client) => {
          // A proved address is written to Turnkey at create and stored
          // as the active recovery email. Without a proof the address
          // stays pending and is not written to Turnkey.
          if (confirmationId && provedEmail) {
            const consumedProof = await consumeReservedCreateProof(client, {
              appId,
              id: confirmationId,
              emailHash: hashEmailForRateLimit(provedEmail)
            });
            if (!consumedProof) throw new Error("Confirm this email before creating the wallet");
            await setPendingRecoveryEmail(client, { appId, userId, email: provedEmail });
            await activateConfirmedRecoveryEmail(client, { appId, userId, email: provedEmail });
          } else if (provedEmail) {
            await setPendingRecoveryEmail(client, {
              appId,
              userId,
              email: provedEmail
            });
          }
          const resource = await insertTurnkeyResource(client, {
            appId,
            userId,
            organizationId: created.subOrganizationId,
            turnkeyRootUserId: created.rootUserId ?? null,
            walletId: created.walletId,
            vaultId: null,
            keyId: null,
            policyId: null,
            defaultAddress,
            defaultPublicKeyHex,
            defaultAddressFormat: addressFormat,
            defaultDerivationPath: derivationPath,
            // Sub-org-with-authenticators creation path.
            authMethod: "passkey",
            keyVerified: defaultPublicKeyHex !== null
          });

          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId,
            eventType: "turnkey.wallet.create",
            entityType: "turnkey_resource",
            entityId: resource.id,
            turnkeyActivityId: created.activityId,
            turnkeyRequestId: null,
            payloadJson: {
              mode: "passkey_suborg",
              subOrganizationId: created.subOrganizationId,
              rootUserId: created.rootUserId,
              walletId: created.walletId,
              addresses: created.addresses,
              defaultAddress
            },
            outcome: "succeeded"
          });

          const responseBody = {
            resourceId: resource.id,
            userId,
            externalUserId,
            organizationId: created.subOrganizationId,
            walletId: created.walletId,
            addresses: created.addresses,
            defaultAddress,
            defaultPublicKeyHex,
            activityId: created.activityId
          };

          await markIdempotencySucceeded(client, consumed.row.id, responseBody);
          return responseBody;
        });

        return response;
      } catch (err: any) {
        await withDbTransaction(db, async (client) => {
          if (confirmationId && isTurnkeyInvalidRequest(err)) {
            await releaseCreateProof(client, { appId, id: confirmationId });
          }
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId,
            eventType: "turnkey.wallet.create",
            entityType: "user",
            entityId: userId,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { error: String(err?.message ?? err) },
            outcome: "failed"
          });
          await markIdempotencyFailed(client, consumed.row.id, { message: String(err?.message ?? err) });
        });
        // Turnkey code 3 is a rejected request body (bad attestation, unknown
        // variant, protobuf syntax error). That is the caller's input.
        if (isTurnkeyInvalidRequest(err)) {
          return reply.badRequest("The wallet provider rejected this request");
        }
        throw err;
      }
    }
  );

  // P1 -- email-only sub-org wallet creation. The created sub-org has
  // no authenticators and no API keys; the client bootstraps a
  // session-grade IndexedDB credential later via OTP_AUTH. The Hub
  // never receives or stores a long-lived signing key for this
  // user. Idempotency, audit, and persistence semantics mirror
  // /turnkey/passkey-wallets verbatim so the operational/runbook
  // story is identical.
  //
  // SECURITY: closed unless EMAIL_WALLET_CREATE_ENABLED (config/env.ts).
  // When it is open, the caller must present a confirmation proof for
  // the address. /recovery/email/signin is the create path shipped
  // clients use, and it proves the inbox before revealing the wallet.
  const requireEmailWalletCreateEnabled: preHandlerHookHandler = async function (_request, reply) {
    if (!server.config.EMAIL_WALLET_CREATE_ENABLED) {
      return reply.gone("Email wallets are created through POST /v1/recovery/email/signin");
    }
  };

  server.post(
    "/turnkey/email-wallets",
    {
      preHandler: [
        requireEmailWalletCreateEnabled,
        server.enforceSessionForRoute("turnkey.email-wallets.create"),
        server.requireSessionForExistingUser
      ],
      schema: {
        summary:
          "Create a non-custodial email-only embedded wallet (sub-org + email root user + wallet)",
        tags: ["turnkey"],
        body: CreateEmailWalletBody,
        response: { 200: CreateWalletResponse },
      },
    },
    async (request, reply) => {
      const appId = request.app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");

      const idempotencyKey = request.headers["idempotency-key"]?.toString();
      if (!idempotencyKey)
        return reply.badRequest("Missing Idempotency-Key header");

      const body = request.body as any;
      const route = "POST /v1/turnkey/email-wallets";
      const requestHash = computeRequestHash(body, request.headers["x-network"]);

      const db = getDbPool();
      const confirmationId = typeof body.confirmationId === "string" ? body.confirmationId : null;
      const provedEmail = String(body.userEmail ?? "").trim().toLowerCase();
      if (!confirmationId || !provedEmail) {
        return reply.badRequest("Confirm this email before creating the wallet");
      }
      const proof = await withDbTransaction(db, (client) =>
        findCreateProof(client, {
          appId,
          id: confirmationId,
          emailHash: hashEmailForRateLimit(provedEmail),
        })
      );
      if (!proof) {
        return reply.badRequest("Confirm this email before creating the wallet");
      }

      const blocked = await withDbTransaction(db, async (client) => {
        await lockEmailWallets(client, { appId, email: provedEmail });
        const resolved = await resolveExistingSignInWallet(client, {
          appId,
          email: provedEmail,
          rootOrganizationId: server.config.TURNKEY_ORGANIZATION_ID,
        });
        if (resolved.wallet || resolved.verifiedPerson) {
          return "This email already has a wallet";
        }
        if (await userHasCredentials(client, { appId, externalUserId: body.externalUserId })) {
          return "This user already has a wallet";
        }
        return null;
      });
      if (blocked) return reply.conflict(blocked);

      const consumed = await withDbTransaction(db, async (client) => {
        const res = await consumeIdempotencyKey({
          client,
          appId,
          key: idempotencyKey,
          route,
          requestHash,
        });
        if (res.kind !== "created") return res;

        const externalUserId = body.externalUserId;
        const user = await getOrCreateUserByExternalId(client, {
          appId,
          externalUserId,
        });
        return { ...res, userId: user.id };
      });

      if (consumed.kind === "replayed") return consumed.response;
      if (consumed.kind === "conflict") return reply.conflict(consumed.reason);
      if (consumed.kind === "in_progress")
        return reply.conflict(consumed.reason);
      if (consumed.kind === "failed")
        return reply
          .code(409)
          .send({ message: consumed.reason, error: consumed.error });

      const userId = (consumed as { userId: string }).userId;
      const externalUserId = body.externalUserId;
      const reservedProof = await withDbTransaction(db, (client) =>
        reserveCreateProof(client, {
          appId,
          id: confirmationId,
          emailHash: hashEmailForRateLimit(provedEmail),
        })
      );
      if (!reservedProof) {
        await withDbTransaction(db, (client) =>
          markIdempotencyFailed(client, consumed.row.id, { message: "Confirm this email before creating the wallet" })
        );
        return reply.conflict("This email confirmation is already being used");
      }
      const walletName =
        body.walletName ??
        `arch-embedded-${userId.slice(0, 8)}-${Date.now().toString(36)}`;
      const networkHint = (request.headers["x-network"] as string)?.toLowerCase();
      const isMainnet = networkHint === "mainnet";
      const addressFormat =
        body.addressFormat ??
        (isMainnet
          ? "ADDRESS_FORMAT_BITCOIN_MAINNET_P2TR"
          : "ADDRESS_FORMAT_BITCOIN_TESTNET_P2TR");
      const derivationPath =
        body.derivationPath ??
        (isMainnet ? "m/86'/0'/0'/0/0" : "m/86'/1'/0'/0/0");

      await withDbTransaction(db, async (client) => {
        await auditEvent({
          client,
          appId,
          requestId: request.id,
          userId,
          eventType: "turnkey.wallet.create",
          entityType: "user",
          entityId: userId,
          turnkeyActivityId: null,
          turnkeyRequestId: null,
          payloadJson: {
            mode: "email_suborg",
            walletName,
            addressFormat,
            derivationPath,
          },
          outcome: "requested",
        });
      });

      try {
        const turnkey = getTurnkeyClient();
        const resumed = createdWalletFromProof(reservedProof.created_wallet);
        const created = resumed ?? await (turnkey as any).createSubOrganizationWithEmailWallet({
          subOrganizationName: `arch-${appId}-${externalUserId}-email`,
          rootUser: {
            userName: String(externalUserId),
            userEmail: provedEmail,
          },
          wallet: {
            walletName,
            addressFormat,
            path: derivationPath,
          },
        });

        const defaultAddress: string | null = resumed?.defaultAddress ?? created.addresses[0] ?? null;
        let defaultPublicKeyHex: string | null = resumed?.defaultPublicKeyHex ?? null;
        if (!resumed || !defaultPublicKeyHex) {
          try {
            const accountsRes = await (
              turnkey as any
            ).getWalletAccountsForOrganization({
              organizationId: created.subOrganizationId,
              walletId: created.walletId,
            });
            const accounts = Array.isArray(accountsRes?.accounts)
              ? accountsRes.accounts
              : [];
            const match = defaultAddress
              ? accounts.find((a: any) => a?.address === defaultAddress)
              : null;
            defaultPublicKeyHex =
              typeof match?.publicKey === "string" ? match.publicKey : null;
          } catch (e: any) {
            request.log.warn(
              {
                err: String(e?.message ?? e),
                orgId: created.subOrganizationId,
                walletId: created.walletId,
              },
              "Failed to fetch Turnkey wallet accounts (email suborg) for default public key",
            );
          }
          await withDbTransaction(db, (client) =>
            recordReservedCreateWallet(client, {
              appId,
              id: confirmationId,
              wallet: {
                subOrganizationId: created.subOrganizationId,
                rootUserId: created.rootUserId ?? null,
                walletId: created.walletId,
                addresses: created.addresses,
                activityId: created.activityId,
                defaultAddress,
                defaultPublicKeyHex,
              },
            })
          );
        }
        if (!defaultPublicKeyHex) {
          throw new Error("The wallet provider did not return a public key");
        }

        const response = await withDbTransaction(db, async (client) => {
          await lockEmailWallets(client, { appId, email: provedEmail });
          const resolved = await resolveExistingSignInWallet(client, {
            appId,
            email: provedEmail,
            rootOrganizationId: server.config.TURNKEY_ORGANIZATION_ID,
          });
          if (resolved.wallet || resolved.verifiedPerson) {
            throw new Error("This email already has a wallet");
          }
          const consumedProof = await consumeReservedCreateProof(client, {
            appId,
            id: confirmationId,
            emailHash: hashEmailForRateLimit(provedEmail),
          });
          if (!consumedProof) throw new Error("Confirm this email before creating the wallet");
          await setPendingRecoveryEmail(client, {
            appId,
            userId,
            email: provedEmail,
          });
          await activateConfirmedRecoveryEmail(client, {
            appId,
            userId,
            email: provedEmail,
          });
          const resource = await insertTurnkeyResource(client, {
            appId,
            userId,
            organizationId: created.subOrganizationId,
            turnkeyRootUserId: created.rootUserId ?? null,
            walletId: created.walletId,
            vaultId: null,
            keyId: null,
            policyId: null,
            defaultAddress,
            defaultPublicKeyHex,
            defaultAddressFormat: addressFormat,
            defaultDerivationPath: derivationPath,
            authMethod: "email",
            keyVerified: true,
          });
          await pinVerifiedEmail(client, { appId, resourceId: resource.id, email: provedEmail });
          const claim = await claimEmailIdentity(client, { appId, userId, email: provedEmail });
          const primaryWritten = await setVerifiedPrimaryEmail(client, { appId, userId, email: provedEmail });
          await recordProvedRecoveryEmail(client, { appId, userId, email: provedEmail });
          if (!claim.ok || !primaryWritten) {
            throw new Error("Verified email identity belongs to another person");
          }

          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId,
            eventType: "turnkey.wallet.create",
            entityType: "turnkey_resource",
            entityId: resource.id,
            turnkeyActivityId: created.activityId,
            turnkeyRequestId: null,
            payloadJson: {
              mode: "email_suborg",
              subOrganizationId: created.subOrganizationId,
              rootUserId: created.rootUserId,
              walletId: created.walletId,
              addresses: created.addresses,
              defaultAddress,
            },
            outcome: "succeeded",
          });

          const responseBody = {
            resourceId: resource.id,
            userId,
            externalUserId,
            organizationId: created.subOrganizationId,
            walletId: created.walletId,
            addresses: created.addresses,
            defaultAddress,
            defaultPublicKeyHex,
            activityId: created.activityId,
          };

          await markIdempotencySucceeded(client, consumed.row.id, responseBody);
          return responseBody;
        });

        return response;
      } catch (err: any) {
        await withDbTransaction(db, async (client) => {
          if (isTurnkeyInvalidRequest(err)) {
            await releaseCreateProof(client, { appId, id: confirmationId });
          }
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId,
            eventType: "turnkey.wallet.create",
            entityType: "user",
            entityId: userId,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { error: String(err?.message ?? err) },
            outcome: "failed",
          });
          await markIdempotencyFailed(client, consumed.row.id, {
            message: String(err?.message ?? err),
          });
        });
        if (isTurnkeyInvalidRequest(err)) {
          return reply.badRequest("The wallet provider rejected this request");
        }
        if (String(err?.message ?? err) === "The wallet provider did not return a public key") {
          return reply.code(502).send({ message: "The wallet provider did not return a public key" });
        }
        if (String(err?.message ?? err) === "This email already has a wallet") {
          return reply.conflict("This email already has a wallet");
        }
        throw err;
      }
    },
  );

  // ── External wallet auth (SIWE / SIWS) ─────────────────────────────
  // Creates a non-custodial sub-org whose root user is authenticated by
  // an Ethereum (secp256k1) or Solana (ed25519) wallet API key instead
  // of a passkey or email OTP.
  server.post(
    "/turnkey/wallet-wallets",
    {
      preHandler: [
        server.enforceSessionForRoute("turnkey.wallet-wallets.create"),
      ],
      schema: {
        summary:
          "Create a non-custodial wallet-authenticated embedded wallet (sub-org + ETH/SOL API key root user + wallet)",
        tags: ["turnkey"],
        body: CreateWalletAuthWalletBody,
        response: { 200: CreateWalletResponse },
      },
    },
    async (request, reply) => {
      const appId = request.app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");

      const idempotencyKey = request.headers["idempotency-key"]?.toString();
      if (!idempotencyKey)
        return reply.badRequest("Missing Idempotency-Key header");

      const body = request.body as any;
      // Validate curve/chain consistency: Ethereum uses secp256k1, Solana uses ed25519.
      if (
        (body.walletChain === "ethereum" &&
          body.curveType !== "API_KEY_CURVE_SECP256K1") ||
        (body.walletChain === "solana" &&
          body.curveType !== "API_KEY_CURVE_ED25519")
      ) {
        return reply.badRequest(
          `curveType ${body.curveType} does not match walletChain ${body.walletChain}`,
        );
      }

      const normalizedPublicKey = String(body.publicKey)
        .trim()
        .replace(/^0x/i, "");
      const route = "POST /v1/turnkey/wallet-wallets";
      const requestHash = computeRequestHash(body, request.headers["x-network"]);

      const db = getDbPool();

      // Returning wallet-auth users on a new browser or cleared storage can
      // resolve their existing wallet-authenticated sub-org idempotently
      // without a prior session bearer: organizationId + defaultAddress are
      // non-secret, and only the external ETH/SOL private key can stamp
      // Turnkey's ACTIVITY_TYPE_STAMP_LOGIN to open a session.
      const existingWalletResource = await withDbTransaction(db, async (client) => {
        const existingUser = await getUserByExternalId(client, {
          appId,
          externalUserId: body.externalUserId,
        });
        if (!existingUser) return null;
        const resources = await listTurnkeyResourcesForUserForApp(client, {
          appId,
          userId: existingUser.id,
        });
        const match = resources.find((row) => {
          if (row.auth_method !== "wallet") return false;
          if (row.wallet_chain !== body.walletChain) return false;
          if (!row.wallet_address) return false;
          return body.walletChain === "ethereum"
            ? row.wallet_address.toLowerCase() === String(body.walletAddress).toLowerCase()
            : row.wallet_address === body.walletAddress;
        });
        if (!match) return null;
        return { userId: existingUser.id, resource: match };
      });

      if (existingWalletResource) {
        const { userId: existingUserId, resource } = existingWalletResource;
        return walletAuthWalletResponse({
          resource,
          userId: existingUserId,
          externalUserId: body.externalUserId,
        });
      }

      // Creating roots the sub-org on body.publicKey forever: require proof
      // the caller holds that key and that it controls walletAddress, or an
      // attacker could bind a victim's address to their own key first and
      // lock the victim out. The resolve path above stays proof-free on
      // purpose: it returns non-secret ids and only the real key can stamp
      // a Turnkey login.
      if (!body.connectMessage || !body.signature) {
        return reply.unauthorized(
          "connectMessage and signature are required to create a wallet-authenticated sub-organization",
        );
      }
      const proofError = verifyWalletAuthProof({
        walletChain: body.walletChain,
        publicKey: normalizedPublicKey,
        walletAddress: String(body.walletAddress),
        connectMessage: body.connectMessage,
        signature: body.signature,
      });
      if (proofError !== null) {
        request.log.warn(
          { route, walletChain: body.walletChain, proofError },
          "wallet-auth possession proof rejected",
        );
        return reply.unauthorized(`wallet signature rejected: ${proofError}`);
      }

      // A concurrent create (or a create under a different externalUserId
      // for the same address) may have landed after the per-user lookup.
      const existingByAddress = await withDbTransaction(db, (client) =>
        findWalletAuthResourceByAddress(client, {
          appId,
          walletChain: body.walletChain,
          walletAddress: String(body.walletAddress),
        }),
      );
      if (existingByAddress?.user_id) {
        return walletAuthWalletResponse({
          resource: existingByAddress,
          userId: existingByAddress.user_id,
          externalUserId: body.externalUserId,
        });
      }

      // If this externalUserId already owns other (non-wallet) credentials,
      // require a valid session before attaching a new wallet-auth sub-org.
      await server.requireSessionForExistingUser.call(server, request, reply, () => {});
      if (reply.sent) return;
      const consumed = await withDbTransaction(db, async (client) => {
        const res = await consumeIdempotencyKey({
          client,
          appId,
          key: idempotencyKey,
          route,
          requestHash,
        });
        if (res.kind !== "created") return res;

        const externalUserId = body.externalUserId;
        const user = await getOrCreateUserByExternalId(client, {
          appId,
          externalUserId,
        });
        return { ...res, userId: user.id };
      });

      if (consumed.kind === "replayed") return consumed.response;
      if (consumed.kind === "conflict") return reply.conflict(consumed.reason);
      if (consumed.kind === "in_progress")
        return reply.conflict(consumed.reason);
      if (consumed.kind === "failed")
        return reply
          .code(409)
          .send({ message: consumed.reason, error: consumed.error });

      const userId = (consumed as { userId: string }).userId;
      const externalUserId = body.externalUserId;
      const walletName =
        body.walletName ??
        body.label ??
        `arch-embedded-${userId.slice(0, 8)}-${Date.now().toString(36)}`;
      const networkHint = (request.headers["x-network"] as string)?.toLowerCase();
      const isMainnet = networkHint === "mainnet";
      const addressFormat =
        body.addressFormat ??
        (isMainnet
          ? "ADDRESS_FORMAT_BITCOIN_MAINNET_P2TR"
          : "ADDRESS_FORMAT_BITCOIN_TESTNET_P2TR");
      const derivationPath =
        body.derivationPath ??
        (isMainnet ? "m/86'/0'/0'/0/0" : "m/86'/1'/0'/0/0");

      await withDbTransaction(db, async (client) => {
        await auditEvent({
          client,
          appId,
          requestId: request.id,
          userId,
          eventType: "turnkey.wallet.create",
          entityType: "user",
          entityId: userId,
          turnkeyActivityId: null,
          turnkeyRequestId: null,
          payloadJson: {
            mode: "wallet_suborg",
            walletChain: body.walletChain,
            walletAddress: body.walletAddress,
            curveType: body.curveType,
            walletName,
            addressFormat,
            derivationPath,
          },
          outcome: "requested",
        });
      });

      try {
        const turnkey = getTurnkeyClient();
        const subOrganizationName = `arch-${appId}-${externalUserId}-wallet`;
        const created = await (
          turnkey as any
        ).createSubOrganizationWithWalletApiKey({
          subOrganizationName,
          rootUser: {
            userName: String(externalUserId),
            apiKeyName: `${body.walletChain}-wallet-auth`,
            publicKey: normalizedPublicKey,
            curveType: body.curveType,
          },
          wallet: {
            walletName,
            addressFormat,
            path: derivationPath,
          },
        });

        const defaultAddress: string | null = created.addresses[0] ?? null;
        let defaultPublicKeyHex: string | null = null;
        try {
          const accountsRes = await (
            turnkey as any
          ).getWalletAccountsForOrganization({
            organizationId: created.subOrganizationId,
            walletId: created.walletId,
          });
          const accounts = Array.isArray(accountsRes?.accounts)
            ? accountsRes.accounts
            : [];
          const match = defaultAddress
            ? accounts.find((a: any) => a?.address === defaultAddress)
            : null;
          defaultPublicKeyHex =
            typeof match?.publicKey === "string" ? match.publicKey : null;
        } catch (e: any) {
          request.log.warn(
            {
              err: String(e?.message ?? e),
              orgId: created.subOrganizationId,
              walletId: created.walletId,
            },
            "Failed to fetch Turnkey wallet accounts (wallet suborg) for default public key",
          );
        }

        const response = await withDbTransaction(db, async (client) => {
          const resource = await insertTurnkeyResource(client, {
            appId,
            userId,
            organizationId: created.subOrganizationId,
            turnkeyRootUserId: created.rootUserId ?? null,
            walletId: created.walletId,
            vaultId: null,
            keyId: null,
            policyId: null,
            defaultAddress,
            defaultPublicKeyHex,
            defaultAddressFormat: addressFormat,
            defaultDerivationPath: derivationPath,
            authMethod: "wallet",
            keyVerified: defaultPublicKeyHex !== null,
            walletChain: body.walletChain,
            walletAddress: body.walletAddress,
          });

          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId,
            eventType: "turnkey.wallet.create",
            entityType: "turnkey_resource",
            entityId: resource.id,
            turnkeyActivityId: created.activityId,
            turnkeyRequestId: null,
            payloadJson: {
              mode: "wallet_suborg",
              walletChain: body.walletChain,
              walletAddress: body.walletAddress,
              subOrganizationId: created.subOrganizationId,
              rootUserId: created.rootUserId,
              walletId: created.walletId,
              addresses: created.addresses,
              defaultAddress,
            },
            outcome: "succeeded",
          });

          const responseBody = {
            resourceId: resource.id,
            userId,
            externalUserId,
            organizationId: created.subOrganizationId,
            walletId: created.walletId,
            addresses: created.addresses,
            defaultAddress,
            defaultPublicKeyHex,
            activityId: created.activityId,
          };

          await markIdempotencySucceeded(client, consumed.row.id, responseBody);
          return responseBody;
        });

        return response;
      } catch (err: any) {
        // The unique index on (app_id, wallet_chain, lower(wallet_address))
        // makes the loser of a concurrent create fail with 23505. Return
        // the winning row instead of a 500; the loser's Turnkey sub-org
        // is unused.
        if (isPostgresUniqueViolation(err)) {
          const winner = await withDbTransaction(db, (client) =>
            findWalletAuthResourceByAddress(client, {
              appId,
              walletChain: body.walletChain,
              walletAddress: String(body.walletAddress),
            }),
          );
          if (winner?.user_id) {
            const responseBody = walletAuthWalletResponse({
              resource: winner,
              userId: winner.user_id,
              externalUserId: body.externalUserId,
            });
            await withDbTransaction(db, async (client) => {
              await markIdempotencySucceeded(client, consumed.row.id, responseBody);
            });
            return responseBody;
          }
        }
        await withDbTransaction(db, async (client) => {
          await auditEvent({
            client,
            appId,
            requestId: request.id,
            userId,
            eventType: "turnkey.wallet.create",
            entityType: "user",
            entityId: userId,
            turnkeyActivityId: null,
            turnkeyRequestId: null,
            payloadJson: { error: String(err?.message ?? err) },
            outcome: "failed",
          });
          await markIdempotencyFailed(client, consumed.row.id, {
            message: String(err?.message ?? err),
          });
        });
        if (isTurnkeyInvalidRequest(err)) {
          return reply.badRequest("The wallet provider rejected this request");
        }
        throw err;
      }
    },
  );

  // ── Removed in P4: POST /turnkey/wallets ───────────────────────────
  // Created a wallet directly inside the Hub's parent Turnkey org.
  // That model leaked custodial keys into the Hub's blast radius;
  // every wallet now lives in its own sub-org with no Hub access to
  // signing material. New wallets are created via POST
  // /turnkey/passkey-wallets or POST /turnkey/email-wallets. Listing
  // legacy parent-org rows is still possible via the GET routes
  // below; recovery filters them out (they predate the new model
  // and can't be re-bound to a sub-org session).

  server.get(
    "/turnkey/wallets",
    {
      // A user with no credential yet has nothing to disclose, so the
      // read stays open for onboarding. Once they own a wallet, the
      // address and public key require a session for that same user.
      // Recovery does not depend on this: verify returns resourceId.
      preHandler: [
        server.enforceSessionForRoute("turnkey.wallets.list"),
        server.requireSessionForExistingUser,
      ],
      schema: {
        summary: "List stored Turnkey wallet resources for a user",
        tags: ["turnkey"],
        querystring: Type.Object({ externalUserId: Type.String({ minLength: 1 }) }),
        response: { 200: ListWalletsResponse }
      }
    },
    async (request, reply) => {
      const appId = request.app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");

      const { externalUserId } = request.query as any;
      const db = getDbPool();
      const user = await withDbTransaction(db, (client) =>
        getUserByExternalId(client, { appId, externalUserId })
      );
      if (!user) return { externalUserId, userId: null, wallets: [] };

      const rows = await withDbTransaction(db, (client) =>
        listTurnkeyResourcesForUserForApp(client, { appId, userId: user.id })
      );

      const rootOrgId = server.config.TURNKEY_ORGANIZATION_ID;
      return {
        externalUserId,
        userId: user.id,
        wallets: rows.map((row) => ({
          id: row.id,
          userId: row.user_id,
          externalUserId,
          organizationId: row.organization_id,
          turnkeyRootUserId: (row as any).turnkey_root_user_id ?? null,
          walletId: row.wallet_id,
          defaultAddress: row.default_address,
          defaultPublicKeyHex: (row as any).default_public_key_hex ?? null,
          defaultAddressFormat: row.default_address_format,
          defaultDerivationPath: row.default_derivation_path,
          createdAt: row.created_at,
          isCustodial: row.organization_id === rootOrgId,
          authMethod: row.auth_method ?? null
        }))
      };
    }
  );

  server.get(
    "/turnkey/wallets/:resourceId",
    {
      preHandler: [
        server.enforceSessionForRoute("turnkey.wallets.get"),
        server.requireSessionForExistingUser,
      ],
      schema: {
        summary: "Get stored Turnkey wallet resource metadata",
        tags: ["turnkey"],
        // turnkey_resources.id is a uuid column.
        params: Type.Object({ resourceId: Type.String({ format: "uuid" }) }),
        querystring: Type.Object({ externalUserId: Type.String({ minLength: 1 }) }),
        response: { 200: GetWalletResponse }
      }
    },
    async (request, reply) => {
      const appId = request.app?.appId;
      if (!appId) return reply.unauthorized("Missing app context");

      const { resourceId } = request.params as any;
      const { externalUserId } = request.query as any;
      const db = getDbPool();
      const user = await withDbTransaction(db, (client) =>
        getUserByExternalId(client, { appId, externalUserId })
      );
      if (!user) return reply.notFound("Unknown externalUserId");
      const row = await withDbTransaction(db, (client) =>
        getTurnkeyResourceByIdForApp(client, { id: resourceId, appId })
      );
      if (!row) return reply.notFound();
      if (row.user_id !== user.id) return reply.forbidden("Resource does not belong to user");

      const rootOrgId = server.config.TURNKEY_ORGANIZATION_ID;
      return {
        id: row.id,
        userId: row.user_id,
        externalUserId,
        organizationId: row.organization_id,
        turnkeyRootUserId: (row as any).turnkey_root_user_id ?? null,
        walletId: row.wallet_id,
        defaultAddress: row.default_address,
        defaultPublicKeyHex: (row as any).default_public_key_hex ?? null,
        defaultAddressFormat: row.default_address_format,
        defaultDerivationPath: row.default_derivation_path,
        createdAt: row.created_at,
        isCustodial: row.organization_id === rootOrgId,
        authMethod: row.auth_method ?? null
      };
    }
  );

  // ── Removed in P4: POST /signing/sign-arch-hash ────────────────────
  // Previously signed an arbitrary 32-byte Arch SanitizedMessage hash
  // with a Hub-held custodial key. All swap-side signing now happens
  // client-side via the session-stamped signer; the original handler
  // was deleted along with the parent-org custodial model. See the
  // P4 plan for migration notes.

  server.get(
    "/turnkey/config",
    {
      schema: {
        summary: "Return public Turnkey configuration needed by client-side passkey flows",
        tags: ["turnkey"],
        response: {
          200: Type.Object({
            organizationId: Type.String(),
            apiBaseUrl: Type.String(),
          })
        }
      }
    },
    async () => {
      return {
        organizationId: server.config.TURNKEY_ORGANIZATION_ID,
        apiBaseUrl: "https://api.turnkey.com",
      };
    }
  );
};
