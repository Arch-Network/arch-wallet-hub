import sensible from "@fastify/sensible";
import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { genRequestId, registerObservability } from "../observability.js";
import { registerAppAuth } from "../appAuth.js";
import { HONEYPOT_PATHS, isHoneypotPath, registerHoneypot } from "../honeypot.js";
import { resetRouteScanForTests } from "../../security/routeScan.js";

async function buildApp() {
  resetRouteScanForTests();
  const logged: Array<Record<string, unknown>> = [];
  const app = Fastify({
    logger: { level: "info", stream: { write: (line: string) => logged.push(JSON.parse(line)) } },
    requestIdHeader: false,
    genReqId: genRequestId,
  });
  await app.register(registerObservability);
  await app.register(registerHoneypot);
  app.get("/v1/health", async () => ({ ok: true }));
  await app.ready();
  return { app, logged };
}

describe("honeypot routes", () => {
  it("recognises the decoy paths, including a trailing slash", () => {
    for (const path of HONEYPOT_PATHS) {
      expect(isHoneypotPath(path)).toBe(true);
      expect(isHoneypotPath(`${path}/`)).toBe(true);
    }
    expect(isHoneypotPath("/v1/health")).toBe(false);
  });

  it("answers a normal 404 and writes HoneypotHit with IP, UA, path, method, request id", async () => {
    const { app, logged } = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/.env",
      remoteAddress: "203.0.113.44",
      headers: { "user-agent": "sqlmap/1.7" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ statusCode: 404, error: "Not Found" });

    const hit = logged.find((line) => line.msg === "HoneypotHit");
    expect(hit).toMatchObject({
      msg: "HoneypotHit",
      remoteAddress: "203.0.113.44",
      userAgent: "sqlmap/1.7",
      path: "/.env",
      method: "GET",
    });
    expect(typeof hit?.reqId).toBe("string");
    await app.close();
  });

  it("returns 404 rather than 401 when app auth is registered", async () => {
    resetRouteScanForTests();
    const app = Fastify();
    await app.register(sensible);
    await app.register(registerHoneypot);
    await app.register(registerAppAuth);
    await app.ready();
    const res = await app.inject({ method: "GET", url: "/v1/debug" });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("does not treat a real route as a honeypot", async () => {
    const { app, logged } = await buildApp();
    const res = await app.inject({ method: "GET", url: "/v1/health" });
    expect(res.statusCode).toBe(200);
    expect(logged.some((line) => line.msg === "HoneypotHit")).toBe(false);
    await app.close();
  });
});
