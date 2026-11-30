import { describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { markSigningRequestFailed, markSigningRequestSucceeded } from "../signingRequests.js";

/**
 * A stand-in for the one row the UPDATE targets: it applies the statement's
 * new status only when the row is `submitted`, the way Postgres applies the
 * `AND status = 'submitted'` predicate. A statement without that predicate
 * overwrites whatever is there.
 */
function rowClient(status: string) {
  const row = { status };
  const client = {
    async query(sql: string) {
      const target = /SET status = '(\w+)'/.exec(sql)![1];
      const guarded = /AND status = 'submitted'/.test(sql);
      if (guarded && row.status !== "submitted") return { rowCount: 0, rows: [] };
      row.status = target;
      return { rowCount: 1, rows: [] };
    },
  };
  return { row, client: client as unknown as PoolClient };
}

describe("signing request reconcile writes", () => {
  it.each([
    ["succeeded", markSigningRequestFailed],
    ["failed", markSigningRequestSucceeded],
    ["pending", markSigningRequestSucceeded],
  ] as const)("leave a %s row alone", async (from, mark) => {
    const { row, client } = rowClient(from);
    const moved = await mark(client, { id: "id", resultJson: {}, errorJson: {} } as never);
    expect(moved).toBe(false);
    expect(row.status).toBe(from);
  });

  it.each([
    [markSigningRequestSucceeded, "succeeded"],
    [markSigningRequestFailed, "failed"],
  ] as const)("move a submitted row on (case %$)", async (mark, to) => {
    const { row, client } = rowClient("submitted");
    expect(await mark(client, { id: "id", resultJson: {}, errorJson: {} } as never)).toBe(true);
    expect(row.status).toBe(to);
  });
});
