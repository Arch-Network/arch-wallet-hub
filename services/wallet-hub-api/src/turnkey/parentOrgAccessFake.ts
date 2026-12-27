/**
 * Stand-in for Turnkey organization access. The parent organization can
 * read a sub-organization and can create one. It cannot stamp a write
 * on a sub-organization.
 */
export function createTurnkeyAccessFake(params: {
  parentOrganizationId: string;
  parentPublicKey: string;
}) {
  const users = new Map<string, { userId: string; userEmail: string | null }>();
  const calls: Array<{
    method: string;
    organizationId: string;
    stampedBy: string;
  }> = [];

  function record(method: string, organizationId: string, stampedBy: string) {
    calls.push({ method, organizationId, stampedBy });
  }

  function rejectParentWrite(organizationId: string, stampedBy: string) {
    if (organizationId !== params.parentOrganizationId && stampedBy === params.parentPublicKey) {
      throw new Error("parent organization cannot write a sub-organization");
    }
  }

  return {
    users,
    calls,
    setUser(organizationId: string, userId: string, userEmail: string | null) {
      users.set(`${organizationId}:${userId}`, { userId, userEmail });
    },
    async createSubOrganization(input: {
      organizationId: string;
      stampedBy: string;
      rootUserId: string;
      userEmail?: string;
    }) {
      record("createSubOrganization", input.organizationId, input.stampedBy);
      if (input.organizationId !== params.parentOrganizationId) {
        throw new Error("sub-organization create must target the parent organization");
      }
      const subOrganizationId = `sub-${users.size + 1}`;
      users.set(`${subOrganizationId}:${input.rootUserId}`, {
        userId: input.rootUserId,
        userEmail: input.userEmail ?? null,
      });
      return { subOrganizationId, rootUserId: input.rootUserId };
    },
    async getUser(input: { organizationId: string; userId: string; stampedBy: string }) {
      record("getUser", input.organizationId, input.stampedBy);
      const user = users.get(`${input.organizationId}:${input.userId}`);
      if (!user) throw new Error("unknown user");
      return user;
    },
    async updateUserEmail(input: {
      organizationId: string;
      userId: string;
      userEmail: string;
      stampedBy: string;
    }) {
      record("updateUserEmail", input.organizationId, input.stampedBy);
      rejectParentWrite(input.organizationId, input.stampedBy);
      const key = `${input.organizationId}:${input.userId}`;
      const user = users.get(key);
      if (!user) throw new Error("unknown user");
      user.userEmail = input.userEmail;
      return { activityId: "act-email" };
    },
  };
}
