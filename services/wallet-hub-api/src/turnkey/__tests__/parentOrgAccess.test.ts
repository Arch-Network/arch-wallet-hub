import { describe, expect, it } from "vitest";
import { createTurnkeyAccessFake } from "../parentOrgAccessFake.js";

describe("Turnkey parent organization access fake", () => {
  it("lets the parent key read a sub-org user and rejects a parent-key write", async () => {
    const fake = createTurnkeyAccessFake({
      parentOrganizationId: "root-org",
      parentPublicKey: "parent-key",
    });
    fake.setUser("sub-1", "root-1", "ada@example.com");
    await expect(
      fake.getUser({ organizationId: "sub-1", userId: "root-1", stampedBy: "parent-key" }),
    ).resolves.toEqual({ userId: "root-1", userEmail: "ada@example.com" });
    await expect(
      fake.updateUserEmail({
        organizationId: "sub-1",
        userId: "root-1",
        userEmail: "new@example.com",
        stampedBy: "parent-key",
      }),
    ).rejects.toThrow(/cannot write a sub-organization/);
    await expect(
      fake.updateUserEmail({
        organizationId: "sub-1",
        userId: "root-1",
        userEmail: "new@example.com",
        stampedBy: "user-session-key",
      }),
    ).resolves.toEqual({ activityId: "act-email" });
    expect(fake.calls.map((call) => [call.method, call.organizationId, call.stampedBy])).toEqual([
      ["getUser", "sub-1", "parent-key"],
      ["updateUserEmail", "sub-1", "parent-key"],
      ["updateUserEmail", "sub-1", "user-session-key"],
    ]);
  });
});
