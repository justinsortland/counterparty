// Deterministic AHJ-mapping source-URL validation — no network calls.
// Distinct from lib/rules/source-url.ts (exact-hostname allowlist for state
// statute sources): official LA County AHJ source material is spread across
// several real subdomains of lacounty.gov (planning., file., permits.), so
// this allowlist is base-domain-aware (hostname equals the domain, or is a
// subdomain of it) rather than requiring an exact hostname match.
export const ALLOWED_AHJ_SOURCE_URL_DOMAINS: readonly string[] = ["lacounty.gov"];

export function isAllowedAhjSourceUrl(
  url: string,
  allowedDomains: readonly string[] = ALLOWED_AHJ_SOURCE_URL_DOMAINS
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;

  return allowedDomains.some(
    (domain) => parsed.hostname === domain || parsed.hostname.endsWith(`.${domain}`)
  );
}
