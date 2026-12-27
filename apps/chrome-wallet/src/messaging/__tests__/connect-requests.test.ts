import { describe, expect, it, vi } from "vitest";
import { createConnectRequests } from "../connect-requests";
import { PENDING_REQUEST_TTL_MS } from "../pending-requests";
import type { PendingRequest } from "../types";

const ORIGIN = "https://dapp.example";
let nextId = 0;

function connect(overrides: Partial<PendingRequest> = {}): PendingRequest {
  return { id: `r${++nextId}`, type: "CONNECT", origin: ORIGIN, createdAt: 1_000, sourceTabId: 1, ...overrides };
}

function setup() {
  const stored = new Map<string, PendingRequest>();
  const openWindows = new Set<number>();
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const openApproval = vi.fn(async (req: PendingRequest) => {
    stored.set(req.id, req);
    await tick();
    const approvalTabId = 100 + openWindows.size;
    openWindows.add(approvalTabId);
    stored.set(req.id, { ...req, approvalTabId });
  });
  const focusTab = vi.fn(async (id: number) => openWindows.has(id));
  const requests = createConnectRequests({
    store: {
      list: async () => [...stored.values()],
      update: async (id, patch) => {
        const current = stored.get(id);
        if (!current) return null;
        const next = { ...current, ...patch };
        stored.set(id, next);
        return next;
      },
    },
    openApproval,
    focusTab,
  });
  return { stored, openWindows, openApproval, focusTab, requests };
}

describe("createConnectRequests", () => {
  it("a burst of 12 calls opens one window and shares one request", async () => {
    const { requests, openApproval, focusTab } = setup();
    const ids = await Promise.all(Array.from({ length: 12 }, () => requests.request(connect())));

    expect(new Set(ids).size).toBe(1);
    expect(openApproval).toHaveBeenCalledTimes(1);
    expect(focusTab).toHaveBeenCalledTimes(11);
  });

  it("remembers every other tab that joined, once each", async () => {
    const { requests, stored } = setup();
    const id = await requests.request(connect({ sourceTabId: 1 }));
    for (const sourceTabId of [2, 1, 3, 2]) await requests.request(connect({ sourceTabId }));

    expect(stored.get(id)).toMatchObject({ sourceTabId: 1, joinedTabIds: [2, 3] });
  });

  it("other origins get their own window", async () => {
    const { requests, openApproval } = setup();
    await Promise.all([requests.request(connect()), requests.request(connect({ origin: "https://other.example" }))]);
    expect(openApproval).toHaveBeenCalledTimes(2);
  });

  it("does not join another kind of request from the same site", async () => {
    const { requests, stored, openWindows, openApproval } = setup();
    openWindows.add(7);
    stored.set("sign", connect({ id: "sign", type: "SIGN_MESSAGE", approvalTabId: 7 }));
    await requests.request(connect());
    expect(openApproval).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["was answered", (s: ReturnType<typeof setup>, id: string) => void s.stored.delete(id), 1_000],
    ["lost its window", (s: ReturnType<typeof setup>) => s.openWindows.clear(), 1_000],
    ["expired", () => {}, 1_001 + PENDING_REQUEST_TTL_MS],
  ])("opens a new window when the earlier request %s", async (_name, change, createdAt) => {
    const s = setup();
    const first = await s.requests.request(connect());
    change(s, first);
    const second = await s.requests.request(connect({ createdAt }));

    expect(second).not.toBe(first);
    expect(s.openApproval).toHaveBeenCalledTimes(2);
  });

  it("opens a new window when the request is answered while this call is joining", async () => {
    const s = setup();
    const first = await s.requests.request(connect());
    s.focusTab.mockImplementationOnce(async () => {
      s.stored.delete(first);
      return true;
    });
    expect(await s.requests.request(connect())).not.toBe(first);
    expect(s.openApproval).toHaveBeenCalledTimes(2);
  });

  it("a window that fails to open fails only its own call", async () => {
    const { requests, openApproval } = setup();
    openApproval.mockRejectedValueOnce(new Error("no window"));
    const [first, second] = await Promise.allSettled([requests.request(connect()), requests.request(connect())]);
    expect(first).toMatchObject({ status: "rejected", reason: new Error("no window") });
    expect(second.status).toBe("fulfilled");
  });
});
