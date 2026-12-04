import fs from "node:fs/promises";
import path from "node:path";
import type { Pool, PoolClient } from "pg";

type AppliedMigration = { id: string };

/**
 * The session advisory lock a migration run holds, so two tasks that boot
 * together don't both apply the same migration. Any fixed bigint will do;
 * it only has to be the same in every process.
 */
export const MIGRATION_LOCK_KEY = 7_426_843_617;

async function ensureMigrationsTable(client: PoolClient) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

async function listMigrationFiles(migrationsDir: string) {
  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(".sql"))
    .map((e) => e.name)
    .sort();
}

async function getAppliedMigrations(client: PoolClient): Promise<Set<string>> {
  const res = await client.query<AppliedMigration>(
    `SELECT id FROM schema_migrations ORDER BY applied_at ASC`
  );
  return new Set(res.rows.map((r) => r.id));
}

/**
 * Apply every migration not yet in `schema_migrations`, each in its own
 * transaction. Everything runs on one checked-out client: BEGIN, the SQL
 * and COMMIT sent through the Pool could each land on a different
 * connection. The run holds an advisory lock, so a second process waits and
 * then sees the first one's migrations as applied.
 */
export async function runMigrations(pool: Pool, migrationsDir: string) {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    try {
      await applyPending(client, migrationsDir);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]).catch((err: Error) => {
        // Closing the connection is what lets the lock go now.
        broken = err;
      });
    }
  } finally {
    client.release(broken);
  }
}

async function applyPending(client: PoolClient, migrationsDir: string) {
  await ensureMigrationsTable(client);

  const [files, applied] = await Promise.all([
    listMigrationFiles(migrationsDir),
    getAppliedMigrations(client)
  ]);

  for (const file of files) {
    if (applied.has(file)) continue;

    const fullPath = path.join(migrationsDir, file);
    const sql = await fs.readFile(fullPath, "utf8");

    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query(`INSERT INTO schema_migrations (id) VALUES ($1)`, [file]);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  }
}
