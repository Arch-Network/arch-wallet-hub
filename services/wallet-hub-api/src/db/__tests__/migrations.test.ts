import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { MIGRATION_LOCK_KEY, runMigrations } from "../migrations.js";

/**
 * A database with `schema_migrations`, transactions and one session advisory
 * lock. Every statement has to go through a checked-out client: the Pool's
 * own `query` throws, since BEGIN and COMMIT sent through it can land on
 * different connections.
 */
function fakeDb(opts: { failUnlock?: boolean } = {}) {
  const applied = new Set<string>();
  const runs = new Map<string, number>();
  let holder: object | null = null;
  let waiters: Array<() => void> = [];
  const released: unknown[] = [];

  const pool = {
    async query() {
      throw new Error("runMigrations must not query through the Pool");
    },
    async connect() {
      const session = {};
      let tx: string[] | null = null;
      return {
        async query(sql: string, params: unknown[] = []) {
          const text = sql.trim();
          if (text.startsWith("SELECT pg_advisory_lock")) {
            expect(params).toEqual([MIGRATION_LOCK_KEY]);
            while (holder && holder !== session) await new Promise<void>((r) => waiters.push(r));
            holder = session;
          } else if (text.startsWith("SELECT pg_advisory_unlock")) {
            if (opts.failUnlock) throw new Error("connection lost");
            holder = null;
            const wake = waiters;
            waiters = [];
            wake.forEach((w) => w());
          } else if (text.startsWith("CREATE TABLE IF NOT EXISTS schema_migrations")) {
            // nothing to do
          } else if (text.startsWith("SELECT id FROM schema_migrations")) {
            return { rows: [...applied].map((id) => ({ id })) };
          } else if (text === "BEGIN") {
            tx = [];
          } else if (text.startsWith("INSERT INTO schema_migrations")) {
            tx!.push(params[0] as string);
          } else if (text === "COMMIT") {
            tx!.forEach((id) => applied.add(id));
            tx = null;
          } else if (text === "ROLLBACK") {
            tx = null;
          } else {
            // A migration body: it must run inside this session's transaction.
            expect(tx).not.toBeNull();
            if (text.includes("FAIL")) throw new Error("migration failed");
            runs.set(text, (runs.get(text) ?? 0) + 1);
            await new Promise((r) => setTimeout(r, 5));
          }
          return { rows: [] };
        },
        release: vi.fn((err?: unknown) => void released.push(err)),
      };
    },
  };
  return { pool: pool as unknown as Pool, applied, runs, released, lockHeld: () => holder !== null };
}

let dir: string;
let failingDir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "migrations-"));
  await fs.writeFile(path.join(dir, "001_a.sql"), "CREATE TABLE a ();");
  await fs.writeFile(path.join(dir, "002_b.sql"), "CREATE TABLE b ();");
  failingDir = await fs.mkdtemp(path.join(os.tmpdir(), "migrations-fail-"));
  await fs.writeFile(path.join(failingDir, "001_a.sql"), "CREATE TABLE a ();");
  await fs.writeFile(path.join(failingDir, "002_bad.sql"), "FAIL;");
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rm(failingDir, { recursive: true, force: true });
});

describe("runMigrations", () => {
  it("applies each migration once when two processes start together", async () => {
    const db = fakeDb();
    await Promise.all([runMigrations(db.pool, dir), runMigrations(db.pool, dir)]);

    expect([...db.applied].sort()).toEqual(["001_a.sql", "002_b.sql"]);
    expect(Object.fromEntries(db.runs)).toEqual({ "CREATE TABLE a ();": 1, "CREATE TABLE b ();": 1 });
    expect(db.lockHeld()).toBe(false);
    expect(db.released).toEqual([undefined, undefined]);
  });

  it("rolls a failed migration back, lets go of the lock and the client, and rethrows", async () => {
    const db = fakeDb();
    await expect(runMigrations(db.pool, failingDir)).rejects.toThrow("migration failed");

    expect([...db.applied]).toEqual(["001_a.sql"]);
    expect(db.lockHeld()).toBe(false);
    expect(db.released).toEqual([undefined]);
  });

  it("closes the connection when the unlock fails, so the lock goes with it", async () => {
    const db = fakeDb({ failUnlock: true });
    await runMigrations(db.pool, dir);
    expect(db.released).toHaveLength(1);
    expect(db.released[0]).toBeInstanceOf(Error);
  });
});
