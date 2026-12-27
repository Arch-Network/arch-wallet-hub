import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "../migrations.js";
import {
  markConfirmationProved,
  reserveConfirmationSend,
  reserveCreateProof,
} from "../recoveryEmail.js";

/**
 * Locking for confirmation sends, proof reservation, and pending-to-proved.
 * These need a real Postgres. CI starts one for the hub job.
 */

const url = process.env.TEST_DATABASE_URL ?? "postgres://wallet:wallet@127.0.0.1:5432/wallet_hub_test";

function assertThrowawayTestDatabase(connectionString: string): void {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error("Refusing to drop schema: TEST_DATABASE_URL is not a valid URL");
  }
  const host = parsed.hostname;
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  const local = host === "127.0.0.1" || host === "localhost" || host === "::1";
  const throwaway = database === "wallet_hub_test" || database.endsWith("_test");
  if (!local || !throwaway) {
    throw new Error("Refusing to drop schema unless the database is a local or CI test database");
  }
}

async function canConnect(): Promise<boolean> {
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 1500 });
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await pool.end();
  }
}

const available = await canConnect();
if (process.env.TEST_DATABASE_URL && !available) {
  throw new Error("TEST_DATABASE_URL is set but Postgres is not reachable");
}

describe.skipIf(!available)("recovery email confirmation locking", () => {
  const pool = new pg.Pool({ connectionString: url });
  let appId = "";

  beforeAll(async () => {
    assertThrowawayTestDatabase(url);
    await pool.query("DROP SCHEMA public CASCADE");
    await pool.query("CREATE SCHEMA public");
    const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../migrations");
    await runMigrations(pool, migrationsDir);
    const app = await pool.query<{ id: string }>(
      `INSERT INTO apps (name) VALUES ('lock-test') RETURNING id`,
    );
    appId = app.rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("lets only one concurrent reserve use a create proof", async () => {
    const row = await pool.query<{ id: string }>(
      `
        INSERT INTO recovery_email_confirmations
          (app_id, user_id, email_hash, status, expires_at)
        VALUES ($1, NULL, 'hash-proof', 'proved', NOW() + INTERVAL '10 minutes')
        RETURNING id
      `,
      [appId],
    );
    const id = row.rows[0]!.id;
    const reserve = async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const reserved = await reserveCreateProof(client, { appId, id, emailHash: "hash-proof" });
        await client.query("COMMIT");
        return reserved;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    };
    const [first, second] = await Promise.all([reserve(), reserve()]);
    const winners = [first, second].filter(Boolean);
    expect(winners).toHaveLength(1);
  });

  it("lets only one concurrent send reservation pass a limit of one", async () => {
    const reserve = async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const reserved = await reserveConfirmationSend(client, {
          appId,
          userId: null,
          emailHash: "hash-send",
          callerKey: "caller-1",
          windowMs: 60 * 60 * 1000,
          maxPerEmail: 1,
          maxPerUser: 10,
          maxPerCaller: 10,
          maxSendsPerChallenge: 5,
          cooldownMs: 0,
        });
        await client.query("COMMIT");
        return reserved;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    };
    const [first, second] = await Promise.all([reserve(), reserve()]);
    const ok = [first, second].filter((row) => row.ok);
    expect(ok).toHaveLength(1);
  });

  it("lets only one concurrent verify move pending to proved", async () => {
    const row = await pool.query<{ id: string }>(
      `
        INSERT INTO recovery_email_confirmations
          (app_id, user_id, email_hash, status, expires_at)
        VALUES ($1, NULL, 'hash-proved', 'pending', NOW() + INTERVAL '10 minutes')
        RETURNING id
      `,
      [appId],
    );
    const id = row.rows[0]!.id;
    const prove = async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const proved = await markConfirmationProved(client, { appId, id, ttlMs: 60_000 });
        await client.query("COMMIT");
        return proved;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    };
    const [first, second] = await Promise.all([prove(), prove()]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
  });
});
