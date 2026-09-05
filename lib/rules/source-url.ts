// Deterministic source-URL validation — no network calls, string/domain
// shape only. Structured as an explicit allowlist array (not a single
// constant) so a future domain (e.g. hcd.ca.gov) can be added without a
// redesign; nothing currently in this pack cites it, so it stays out.
export const ALLOWED_SOURCE_URL_DOMAINS: readonly string[] = [
  "leginfo.legislature.ca.gov",
  // Official online host for the Los Angeles County Code of Ordinances (see
  // lib/rules/los-angeles-county-building-adu.ts) — Municode is the
  // publisher/host, not the issuing authority (Los Angeles County itself
  // is). Exact-host match only, via isAllowedSourceUrl()'s hostname
  // equality check below — never a wildcard/suffix match, so a lookalike
  // host such as "library.municode.com.evil.example" is still rejected.
  "library.municode.com",
];

export function isAllowedSourceUrl(
  url: string,
  allowedDomains: readonly string[] = ALLOWED_SOURCE_URL_DOMAINS
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  return allowedDomains.includes(parsed.hostname);
}
