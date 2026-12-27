import { describe, expect, it } from "vitest";
import { claimEmailIdentity } from "../../db/identities.js";
import { activateConfirmedRecoveryEmail, markActiveRecoveryEmailVerified, recordProvedRecoveryEmail } from "../../db/recoveryEmail.js";
import { resolveExistingSignInWallet } from "../../recovery/signInWallet.js";

/**
 * Confirming a recovery email must not claim the sign-in identity.
 * These tests run the real claimEmailIdentity and
 * resolveExistingSignInWallet queries against an in-memory store.
 */

type User = {
  id: string;
  app_id: string;
  external_user_id: string;
  primary_email: string | null;
  email_verified_at: string | null;
  recovery_email: string | null;
  recovery_email_pending: string | null;
  recovery_email_verified_at: string | null;
  recovery_email_set_at: string | null;
  created_at: string;
};

type Identity = {
  id: string;
  app_id: string;
  user_id: string;
  kind: string;
  subject: string;
  verified_at: string | null;
};

type Resource = {
  id: string;
  app_id: string;
  user_id: string;
  organization_id: string;
  turnkey_root_user_id: string;
  auth_method: string;
  default_address: string;
  default_public_key_hex: string;
  verified_email: string | null;
  created_at: string;
};

function memoryDb() {
  const users: User[] = [];
  const identities: Identity[] = [];
  const resources: Resource[] = [];

  const client = {
    async query(sql: string, params: unknown[] = []) {
      const text = sql.replace(/\s+/g, " ");
      if (text.includes("INSERT INTO user_identities")) {
        const [appId, userId, subject, emailAtLink] = params as string[];
        const existing = identities.find((row) => row.app_id === appId && row.kind === "email" && row.subject === subject);
        if (!existing) {
          const row = {
            id: `ident-${identities.length + 1}`,
            app_id: appId,
            user_id: userId,
            kind: "email",
            subject,
            verified_at: "now",
            email_at_link: emailAtLink,
          };
          identities.push(row);
          return { rows: [row], rowCount: 1 };
        }
        if (existing.user_id === userId || existing.verified_at === null) {
          existing.user_id = userId;
          existing.verified_at = existing.verified_at ?? "now";
          return { rows: [existing], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (text.includes("FROM user_identities WHERE app_id")) {
        const [appId, kind, subject] = params as string[];
        const row = identities.find((item) => item.app_id === appId && item.kind === kind && item.subject === subject);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (text.includes("FROM users") && text.includes("email_verified_at IS NOT NULL")) {
        const [appId, email] = params as string[];
        const row = users.find(
          (user) =>
            user.app_id === appId &&
            user.primary_email?.toLowerCase() === email.toLowerCase() &&
            user.email_verified_at,
        );
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (text.includes("FROM users WHERE app_id") && text.includes("AND id =")) {
        const [appId, userId] = params as string[];
        const row = users.find((user) => user.app_id === appId && user.id === userId);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (text.includes("FROM turnkey_resources WHERE app_id") && text.includes("AND user_id")) {
        const [appId, userId] = params as string[];
        const rows = resources.filter((row) => row.app_id === appId && row.user_id === userId);
        return { rows, rowCount: rows.length };
      }
      if (text.includes("lower(r.verified_email)")) {
        const [appId, email] = params as string[];
        const row = resources.find((item) => item.app_id === appId && item.verified_email === email);
        const user = row ? users.find((item) => item.id === row.user_id) : null;
        return { rows: row ? [{ ...row, external_user_id: user?.external_user_id ?? null }] : [], rowCount: row ? 1 : 0 };
      }
      if (text.includes("lower(u.recovery_email)")) {
        const [appId, email, rootOrg] = params as string[];
        const row = resources.find((item) => {
          const user = users.find((candidate) => candidate.id === item.user_id);
          return (
            item.app_id === appId &&
            user?.recovery_email?.toLowerCase() === email &&
            item.auth_method === "email" &&
            item.organization_id !== rootOrg &&
            item.verified_email === null
          );
        });
        const user = row ? users.find((item) => item.id === row.user_id) : null;
        return { rows: row ? [{ ...row, external_user_id: user?.external_user_id ?? null }] : [], rowCount: row ? 1 : 0 };
      }
      if (text.includes("UPDATE users") && text.includes("recovery_email =")) {
        const [userId, appId, email] = params as string[];
        const user = users.find((item) => item.id === userId && item.app_id === appId);
        if (!user) return { rows: [], rowCount: 0 };
        if (text.includes("recovery_email_verified_at = NOW()")) {
          if (user.recovery_email_pending !== email && user.recovery_email !== email) return { rows: [], rowCount: 0 };
          user.recovery_email = email;
          user.recovery_email_verified_at = "now";
          user.recovery_email_pending = null;
          return { rows: [], rowCount: 1 };
        }
        if (user.recovery_email && user.recovery_email !== email) return { rows: [], rowCount: 0 };
        user.recovery_email = email;
        user.recovery_email_verified_at = user.recovery_email_verified_at ?? "now";
        return { rows: [], rowCount: 1 };
      }
      if (text.includes("recovery_email_verified_at = COALESCE")) {
        const [userId, appId] = params as string[];
        const user = users.find((item) => item.id === userId && item.app_id === appId);
        if (user) user.recovery_email_verified_at = user.recovery_email_verified_at ?? "now";
        return { rows: [], rowCount: user ? 1 : 0 };
      }
      if (text.includes("SELECT id, recovery_email, recovery_email_pending")) {
        const [appId, userId] = params as string[];
        const row = users.find((user) => user.app_id === appId && user.id === userId);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      throw new Error(`unexpected sql: ${text}`);
    },
  };

  return { users, identities, resources, client };
}

describe("recovery email confirmation does not claim sign-in", () => {
  it("lets a second user confirm the same recovery email without taking the verified identity", async () => {
    const db = memoryDb();
    db.users.push(
      {
        id: "user-a",
        app_id: "app",
        external_user_id: "install-a",
        primary_email: "ada@example.com",
        email_verified_at: "then",
        recovery_email: "ada@example.com",
        recovery_email_pending: null,
        recovery_email_verified_at: "then",
        recovery_email_set_at: "then",
        created_at: "1",
      },
      {
        id: "user-b",
        app_id: "app",
        external_user_id: "install-b",
        primary_email: null,
        email_verified_at: null,
        recovery_email: null,
        recovery_email_pending: "ada@example.com",
        recovery_email_verified_at: null,
        recovery_email_set_at: null,
        created_at: "2",
      },
    );
    db.identities.push({
      id: "ident-a",
      app_id: "app",
      user_id: "user-a",
      kind: "email",
      subject: "ada@example.com",
      verified_at: "then",
    });

    const claim = await claimEmailIdentity(db.client as never, {
      appId: "app",
      userId: "user-b",
      email: "ada@example.com",
    });
    expect(claim).toEqual({ ok: false, ownerUserId: "user-a" });

    const activated = await activateConfirmedRecoveryEmail(db.client as never, {
      appId: "app",
      userId: "user-b",
      email: "ada@example.com",
    });
    expect(activated).toBe(true);
    expect(db.users.find((user) => user.id === "user-b")?.recovery_email).toBe("ada@example.com");
    expect(db.users.find((user) => user.id === "user-b")?.email_verified_at).toBeNull();
    expect(db.identities[0]?.user_id).toBe("user-a");
  });

  it("does not make a passkey confirmation hide an older unverified email wallet", async () => {
    const db = memoryDb();
    db.users.push(
      {
        id: "email-user",
        app_id: "app",
        external_user_id: "email-install",
        primary_email: "ada@example.com",
        email_verified_at: null,
        recovery_email: "ada@example.com",
        recovery_email_pending: null,
        recovery_email_verified_at: null,
        recovery_email_set_at: "then",
        created_at: "1",
      },
      {
        id: "passkey-user",
        app_id: "app",
        external_user_id: "passkey-install",
        primary_email: null,
        email_verified_at: null,
        recovery_email: null,
        recovery_email_pending: "ada@example.com",
        recovery_email_verified_at: null,
        recovery_email_set_at: null,
        created_at: "2",
      },
    );
    db.resources.push(
      {
        id: "email-wallet",
        app_id: "app",
        user_id: "email-user",
        organization_id: "email-sub",
        turnkey_root_user_id: "email-root",
        auth_method: "email",
        default_address: "tb1p-email",
        default_public_key_hex: "02aa",
        verified_email: null,
        created_at: "1",
      },
      {
        id: "passkey-wallet",
        app_id: "app",
        user_id: "passkey-user",
        organization_id: "passkey-sub",
        turnkey_root_user_id: "passkey-root",
        auth_method: "passkey",
        default_address: "tb1p-passkey",
        default_public_key_hex: "02bb",
        verified_email: null,
        created_at: "2",
      },
    );

    await activateConfirmedRecoveryEmail(db.client as never, {
      appId: "app",
      userId: "passkey-user",
      email: "ada@example.com",
    });
    await recordProvedRecoveryEmail(db.client as never, {
      appId: "app",
      userId: "passkey-user",
      email: "ada@example.com",
    });
    await markActiveRecoveryEmailVerified(db.client as never, {
      appId: "app",
      userId: "passkey-user",
      emailHash: "unused",
      hashEmail: () => "unused",
    });

    const resolved = await resolveExistingSignInWallet(db.client as never, {
      appId: "app",
      email: "ada@example.com",
      rootOrganizationId: "root-org",
    });
    expect(resolved.verifiedPerson).toBeNull();
    expect(resolved.wallet?.id).toBe("email-wallet");
    expect(db.users.find((user) => user.id === "passkey-user")?.email_verified_at).toBeNull();
  });
});
