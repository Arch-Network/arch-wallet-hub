import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import sensible from "@fastify/sensible";
import { createIndexerClient } from "../../indexer/client.js";
import { setIndexerClient, setNetworkIndexerClient } from "../../indexer/store.js";
import { registerIndexerRoutes } from "../../routes/indexer.js";
import { hubErrorHandler } from "../../plugins/errorHandler.js";
import { waitForActivity } from "../../turnkey/activity.js";
import { isTimeoutError, UpstreamTimeoutError, withTimeout } from "../timeout.js";

const indexerClient = () =>
  createIndexerClient({
    config: { INDEXER_BASE_URL: "https://indexer.test", INDEXER_TIMEOUT_MS: 10 },
  } as unknown as FastifyInstance)!;

/** `fetch` against an indexer that never answers. */
function stubHangingIndexer() {
  vi.stubGlobal(
    "fetch",
    (_url: string, init: RequestInit) =>
      new Promise((_, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
      }),
  );
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (err) {
    return err;
  }
  throw new Error("expected a rejection");
}

let app: FastifyInstance | undefined;

afterEach(async () => {
  vi.unstubAllGlobals();
  await app?.close();
  app = undefined;
});

describe("indexer client", () => {
  it.each([
    ["a read", (c: ReturnType<typeof indexerClient>) => c.getNetworkStats()],
    ["a JSON write", (c: ReturnType<typeof indexerClient>) => c.requestFaucetAirdrop("a")],
    ["a text write", (c: ReturnType<typeof indexerClient>) => c.broadcastBtcTransaction("00")],
    ["a binary read", (c: ReturnType<typeof indexerClient>) => c.getBtcInscriptionContent("i0")],
  ])("throws a typed timeout for %s", async (_what, call) => {
    stubHangingIndexer();

    const err = await rejection(call(indexerClient()));

    expect(err).toBeInstanceOf(UpstreamTimeoutError);
    expect(err).toMatchObject({ code: "TIMEOUT" });
    expect((err as Error).message).toMatch(/^Indexer request timeout after 10ms: https:\/\/indexer\.test\//);
  });

  it("leaves a connection failure as it was", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    const err = await rejection(indexerClient().getNetworkStats());
    expect(err).toBeInstanceOf(TypeError);
    expect(isTimeoutError(err)).toBe(false);
  });
});

describe("indexer proxy", () => {
  async function proxyFor() {
    const client = indexerClient();
    setIndexerClient(client);
    setNetworkIndexerClient("testnet", client);
    setNetworkIndexerClient("mainnet", client);
    app = Fastify({ logger: false });
    await app.register(sensible);
    await app.register(registerIndexerRoutes, { prefix: "/v1" });
    await app.ready();
    return app;
  }

  it("keeps the 502 envelope and adds the timeout code", async () => {
    stubHangingIndexer();
    const res = await (await proxyFor()).inject({ method: "GET", url: "/v1/indexer/arch/accounts/timeout-1" });

    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ statusCode: 502, error: "BadGateway", code: "TIMEOUT" });
  });

  it("adds no code to any other upstream failure", async () => {
    vi.stubGlobal("fetch", async () => new Response("down", { status: 500 }));
    const res = await (await proxyFor()).inject({ method: "GET", url: "/v1/indexer/arch/accounts/timeout-2" });

    expect(res.statusCode).toBe(502);
    expect(res.json()).not.toHaveProperty("code");
  });
});

describe("root error handler", () => {
  async function answerFor(err: unknown) {
    app = Fastify({ logger: false });
    app.setErrorHandler(hubErrorHandler);
    app.get("/x", async () => {
      throw err;
    });
    const res = await app.inject({ method: "GET", url: "/x" });
    return { status: res.statusCode, body: res.json() };
  }

  it.each([
    ["an upstream timeout", new UpstreamTimeoutError("Indexer request timeout: https://secret.test")],
    ["an AbortSignal.timeout rejection", new DOMException("aborted due to timeout", "TimeoutError")],
  ])("answers %s with a 504 that hides the internal text", async (_what, err) => {
    const { status, body } = await answerFor(err);

    expect(status).toBe(504);
    expect(body).toMatchObject({
      statusCode: 504,
      code: "TIMEOUT",
      message: "The Hub could not complete the request",
    });
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  it("answers any other failure with a 500 and no code", async () => {
    const { status, body } = await answerFor(new Error("boom"));
    expect(status).toBe(500);
    expect(body).not.toHaveProperty("code");
  });
});

describe("other upstream waits", () => {
  it("types a Turnkey activity that never settles", async () => {
    const err = await rejection(
      waitForActivity({
        activityId: "a1",
        organizationId: "o1",
        getActivity: async () => ({ status: "ACTIVITY_STATUS_PENDING" }),
        maxAttempts: 2,
        sleep: async () => {},
      }),
    );
    expect(err).toBeInstanceOf(UpstreamTimeoutError);
  });

  it("withTimeout rejects typed, and passes a result or failure through", async () => {
    await expect(withTimeout(new Promise(() => {}), 5, "slow")).rejects.toBeInstanceOf(UpstreamTimeoutError);
    await expect(withTimeout(Promise.resolve(1), 5, "slow")).resolves.toBe(1);
    await expect(withTimeout(Promise.reject(new TypeError("x")), 5, "slow")).rejects.toBeInstanceOf(TypeError);
  });
});
