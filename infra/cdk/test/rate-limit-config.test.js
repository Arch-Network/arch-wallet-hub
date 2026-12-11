"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const stack = fs.readFileSync(path.join(__dirname, "../lib/wallet-hub-stack.ts"), "utf8");

function envValue(name) {
  const match = stack.match(new RegExp(`${name}:\\s*"([^"]*)"`));
  assert.ok(match, `${name} is set in wallet-hub-stack.ts`);
  return match[1];
}

test("prod log-mode enforces auth, recovery, and global, not the volume groups", () => {
  assert.equal(envValue("RATE_LIMIT_ENABLED"), "log");
  const groups = envValue("RATE_LIMIT_ENFORCE_GROUPS").split(",").map((s) => s.trim()).filter(Boolean).sort();
  assert.deepEqual(groups, ["auth", "global", "recovery"]);
  for (const volume of ["indexer", "send", "report"]) {
    assert.equal(groups.includes(volume), false);
  }
});
