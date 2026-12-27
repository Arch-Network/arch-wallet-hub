import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { genRequestId, registerObservability } from "../../plugins/observability.js";
import { resetRouteScanForTests, ROUTE_SCAN_THRESHOLD } from "../routeScan.js";

afterEach(() => {
  resetRouteScanForTests();
});

async function buildApp() {
  resetRouteScanForTests();
  const logged: Array<Record<string, unknown>> = [];
  const app = Fastify({
    logger: { level: "info", stream: { write: (line: string) => logged.push(JSON.parse(line)) } },
    requestIdHeader: false,
    genReqId: genRequestId,
  });
  await app.register(registerObservability);
  app.get("/v1/health", async () => ({ ok: true }));
  await app.ready();
  return { app, logged };
}

describe("RouteScan", () => {
  it("emits one RouteScan line with IP, user agent, and sampled 404 paths", async () => {
    const { app, logged } = await buildApp();
    for (let i = 0; i < ROUTE_SCAN_THRESHOLD; i++) {
      const res = await app.inject({
        method: "GET",
        url: `/v1/does-not-exist-${i}`,
        remoteAddress: "186.244.247.117",
        headers: { "user-agent": "Mozilla/5.0 probe" },
      });
      expect(res.statusCode).toBe(404);
    }

    const scans = logged.filter((line) => line.msg === "RouteScan");
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatchObject({
      remoteAddress: "186.244.247.117",
      userAgent: "Mozilla/5.0 probe",
      notFoundCount: ROUTE_SCAN_THRESHOLD,
    });
    expect(scans[0]?.sampledPaths).toEqual(
      expect.arrayContaining(["/v1/does-not-exist-0", "/v1/does-not-exist-1"]),
    );
    expect((scans[0]?.sampledPaths as string[]).length).toBeLessThanOrEqual(8);

    const completed = logged.filter((line) => line.msg === "request.completed" && line.statusCode === 404);
    expect(completed[0]).toMatchObject({
      remoteAddress: "186.244.247.117",
      userAgent: "Mozilla/5.0 probe",
    });
    await app.close();
  });

  it("does not emit RouteScan below the threshold", async () => {
    const { app, logged } = await buildApp();
    for (let i = 0; i < ROUTE_SCAN_THRESHOLD - 1; i++) {
      await app.inject({ method: "GET", url: `/missing-${i}`, remoteAddress: "203.0.113.1" });
    }
    expect(logged.some((line) => line.msg === "RouteScan")).toBe(false);
    await app.close();
  });
});
