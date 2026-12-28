import type { FastifyRequest } from "fastify";
import { clientUserAgent, logSecurityEvent, pathOf, SECURITY_EVENT } from "./events.js";

/** Same window and count as the RouteScan alarm in api-error-alarms.ts. */
export const ROUTE_SCAN_WINDOW_MS = 5 * 60_000;
export const ROUTE_SCAN_THRESHOLD = 25;
const SAMPLE_PATHS = 8;
const MAX_TRACKED_IPS = 10_000;

type Bucket = {
  count: number;
  resetAt: number;
  paths: string[];
  userAgent: string;
  emitted: boolean;
};

const buckets = new Map<string, Bucket>();

export function resetRouteScanForTests(): void {
  buckets.clear();
}

function bucketFor(ip: string, now: number): Bucket {
  let bucket = buckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    buckets.delete(ip);
    bucket = { count: 0, resetAt: now + ROUTE_SCAN_WINDOW_MS, paths: [], userAgent: "", emitted: false };
    buckets.set(ip, bucket);
    if (buckets.size > MAX_TRACKED_IPS) buckets.delete(buckets.keys().next().value!);
  }
  return bucket;
}

/**
 * Count a 404 from this client. When the window reaches the RouteScan
 * threshold, emit one RouteScan line that carries the IP, user agent,
 * and a sample of the paths — the Contributor Insights alarm cannot.
 */
export function noteNotFound(request: FastifyRequest): void {
  const now = Date.now();
  const bucket = bucketFor(request.ip, now);
  bucket.count += 1;
  bucket.userAgent = clientUserAgent(request);
  const path = pathOf(request.url);
  if (bucket.paths.length < SAMPLE_PATHS && !bucket.paths.includes(path)) {
    bucket.paths.push(path);
  }
  if (bucket.emitted || bucket.count < ROUTE_SCAN_THRESHOLD) return;
  bucket.emitted = true;
  logSecurityEvent(request, SECURITY_EVENT.routeScan, {
    notFoundCount: bucket.count,
    sampledPaths: bucket.paths,
    windowMs: ROUTE_SCAN_WINDOW_MS,
  });
}
