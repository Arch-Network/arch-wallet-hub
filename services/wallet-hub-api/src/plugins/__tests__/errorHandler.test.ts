import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import { Type } from "@sinclair/typebox";
import { hubErrorHandler, INVALID_INPUT_MESSAGE, SERVER_ERROR_MESSAGE } from "../errorHandler.js";
import { genRequestId, registerObservability } from "../observability.js";
import { RATE_LIMITS, registerRateLimit } from "../rateLimit.js";

/**
 * Without a root error handler Fastify answers a 5xx with the error's own
 * message: a Postgres 22P02, or a Turnkey error that names the user's email.
 * The handler keeps every 4xx body as Fastify writes it and answers a 5xx
 * with a fixed message and the request id.
 */
async function build(opts: { withHandler: boolean }) {
  const logged: Array<Record<string, any>> = [];
  const app = Fastify({
    requestIdHeader: false,
    genReqId: genRequestId,
    logger: {
      level: "info",
      stream: { write: (line: string) => void logged.push(JSON.parse(line)) },
    },
  });
  await app.register(sensible);
  if (opts.withHandler) app.setErrorHandler(hubErrorHandler);
  await app.register(registerObservability);
  await app.register(async (routes) => {
    routes.get("/pg", async () => {
      throw Object.assign(new Error('invalid input syntax for type uuid: "not-a-uuid"'), { code: "22P02" });
    });
    routes.get("/pg-wrapped", async () => {
      const pg = Object.assign(new Error('invalid input syntax for type uuid: "chal_empty_x"'), { code: "22P02" });
      throw Object.assign(new Error("query failed"), { cause: pg });
    });
    routes.get("/turnkey", async () => {
      throw new Error("Turnkey error 3: no user found for alice@example.com");
    });
    routes.get("/not-implemented", async (_req, reply) => reply.notImplemented("Indexer not configured"));
    routes.get("/bad-request", async (_req, reply) => reply.badRequest("Missing Idempotency-Key header"));
    routes.get("/declared-409", async () => {
      throw Object.assign(new Error("already submitted"), { statusCode: 409 });
    });
    routes.get(
      "/validated/:id",
      { schema: { params: Type.Object({ id: Type.String({ format: "uuid" }) }) } },
      async () => ({ ok: true }),
    );
  });
  await app.ready();
  return { app, logged };
}

describe("hubErrorHandler", () => {
  it("answers a thrown 500 with a fixed message and the request id, and logs the error", async () => {
    const { app, logged } = await build({ withHandler: true });
    const res = await app.inject({ method: "GET", url: "/turnkey", headers: { "x-request-id": "req-abc" } });

    expect(res.statusCode).toBe(500);
    expect(res.headers["x-request-id"]).toBe("req-abc");
    expect(res.json()).toEqual({
      statusCode: 500,
      error: "Internal Server Error",
      message: SERVER_ERROR_MESSAGE,
      requestId: "req-abc",
    });
    expect(res.body).not.toContain("alice@example.com");

    const line = logged.find((l) => l.level === 50 && l.reqId === "req-abc");
    expect(line?.err?.message).toContain("alice@example.com");
    await app.close();
  });

  it.each(["/pg", "/pg-wrapped"])(
    "maps a Postgres 22P02 on %s to 400 without leaking the database error",
    async (url) => {
      const { app, logged } = await build({ withHandler: true });
      const res = await app.inject({ method: "GET", url, headers: { "x-request-id": "req-pg" } });
      expect(res.statusCode).toBe(400);
      expect(res.headers["x-request-id"]).toBe("req-pg");
      expect(res.json()).toEqual({
        statusCode: 400,
        error: "Bad Request",
        message: INVALID_INPUT_MESSAGE,
        requestId: "req-pg",
      });
      expect(res.body).not.toContain("22P02");
      expect(res.body).not.toContain("invalid input syntax");
      expect(res.body).not.toContain("not-a-uuid");
      expect(res.body).not.toContain("chal_empty_");

      const line = logged.find((l) => l.reqId === "req-pg" && l.msg === "rejected invalid database input");
      expect(line?.level).toBe(40);
      expect(JSON.stringify(line?.err)).toContain("invalid input syntax");
      await app.close();
    },
  );

  it("keeps a 5xx httpError's status but not its message", async () => {
    const { app } = await build({ withHandler: true });
    const res = await app.inject({ method: "GET", url: "/not-implemented" });
    expect(res.statusCode).toBe(501);
    expect(res.json()).toMatchObject({ statusCode: 501, error: "Not Implemented", message: SERVER_ERROR_MESSAGE });
    await app.close();
  });

  it.each(["/bad-request", "/declared-409", "/validated/not-a-uuid"])(
    "answers %s exactly as Fastify's default handler does",
    async (url) => {
      const before = await build({ withHandler: false });
      const after = await build({ withHandler: true });
      const expected = await before.app.inject({ method: "GET", url });
      const actual = await after.app.inject({ method: "GET", url });

      expect(actual.statusCode).toBe(expected.statusCode);
      expect(actual.statusCode).toBeLessThan(500);
      expect(actual.json()).toEqual(expected.json());
      await before.app.close();
      await after.app.close();
    },
  );

  it("preserves HTTP 429 from registerRateLimit on a route with a 200 response schema", async () => {
    const app = Fastify();
    app.decorate("config", {
      RATE_LIMIT_ENABLED: "enforce",
      RATE_LIMIT_ENFORCE_GROUPS: [],
    } as never);
    await app.register(sensible);
    app.setErrorHandler(hubErrorHandler);
    await app.register(registerRateLimit);
    app.get(
      "/limited",
      {
        config: { rateLimitGroup: "report" },
        schema: { response: { 200: Type.Object({ ok: Type.Boolean() }) } },
      },
      async () => ({ ok: true }),
    );
    await app.ready();

    for (let i = 0; i < RATE_LIMITS.report.max; i++) {
      const ok = await app.inject({ method: "GET", url: "/limited" });
      expect(ok.statusCode).toBe(200);
    }

    const limited = await app.inject({ method: "GET", url: "/limited" });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({
      statusCode: 429,
      error: "TooManyRequests",
    });
    await app.close();
  });
});
