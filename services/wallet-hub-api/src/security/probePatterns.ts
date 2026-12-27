/**
 * Obvious SQLi / SSTI / traversal tokens seen in Wallet Hub probes
 * (app names such as `x'; SELECT pg_sleep(3)--` and `{{7*7}}${7*7}<%=7*7%>`).
 * Matching is intentionally narrow so signed payloads are not scanned here;
 * callers pass app names, query/path, and non-secret headers.
 */
const PATTERNS: ReadonlyArray<{ id: string; test: (value: string) => boolean }> = [
  { id: "pg_sleep", test: (value) => /pg_sleep/i.test(value) },
  { id: "{{7*7}}", test: (value) => value.includes("{{7*7}}") },
  { id: "${", test: (value) => value.includes("${") },
  { id: "<%=", test: (value) => value.includes("<%=") },
  { id: "../", test: (value) => value.includes("../") },
];

export function findProbePatterns(value: string): string[] {
  if (!value) return [];
  return PATTERNS.filter((pattern) => pattern.test(value)).map((pattern) => pattern.id);
}

export function firstProbePattern(value: string): string | undefined {
  return findProbePatterns(value)[0];
}
