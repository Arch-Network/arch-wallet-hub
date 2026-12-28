import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { genRequestId, registerObservability } from "../observability.js";
import { probePatternsInRequest, registerProbeDetect } from "../probeDetect.js";

describe("probePatternsInRequest", () => {
  it("finds tokens in the URL and in ordinary headers", () => {
    expect(probePatternsInRequest("/v1/apps?q=pg_sleep(3)", {})).toEqual(["pg_sleep"]);
    expect(probePatternsInRequest("/v1/health", { "x-forwarded-host": "{{7*7}}" })).toEqual(["{{7*7}}"]);
  });

  it("does not scan API key headers", () => {
    expect(probePatternsInRequest("/v1/health", { "x-api-key": "pg_sleep" })).toEqual([]);
    expect(probePatternsInRequest("/v1/health", { authorization: "Bearer ${secret}" })).toEqual([]);
  });
});

describe("probe detect hook", () => {
  it("writes ProbePayload without changing the response", async () => {
    const logged: Array<Record<string, unknown>> = [];
    const app = Fastify({
      logger: { level: "info", stream: { write: (line: string) => logged.push(JSON.parse(line)) } },
      requestIdHeader: false,
      genReqId: genRequestId,
    });
    await app.register(registerObservability);
    await app.register(registerProbeDetect);
    app.get("/v1/health", async () => ({ ok: true }));
    await app.ready();

    const res = await app.inject({
      method: "GET",
      url: "/v1/health?x=../etc/passwd",
      remoteAddress: "198.51.100.9",
      headers: { "user-agent": "probe" },
    });
    expect(res.statusCode).toBe(200);
    expect(logged.find((line) => line.msg === "ProbePayload")).toMatchObject({
      remoteAddress: "198.51.100.9",
      userAgent: "probe",
      patterns: ["../"],
      source: "request",
    });
    await app.close();
  });
});
