/**
 * Parses the optional `TRUST_PROXY` environment variable into a value for
 * Express's `trust proxy` setting.
 *
 * Security defaults:
 * - Unset / "false" / "0" / "none" -> false (trust no proxy, ignore
 *   X-Forwarded-For completely).
 * - "true" / "all" / "*" -> false. Trusting every hop lets any direct client
 *   spoof X-Forwarded-For and bypass per-IP limits such as the AI assistant
 *   rate limiter, so it is never accepted.
 * - A bounded hop count (1-10) or an explicit comma-separated list of IP
 *   addresses / CIDR ranges / Express presets (loopback, linklocal,
 *   uniquelocal). Catch-all CIDRs such as 0.0.0.0/0 or ::/0 are rejected.
 */
const TRUST_PROXY_PRESETS = new Set(["loopback", "linklocal", "uniquelocal"]);

function isValidIpv4(value: string): boolean {
  const parts = value.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function isValidProxyEntry(entry: string): boolean {
  const lower = entry.toLowerCase();
  if (TRUST_PROXY_PRESETS.has(lower)) return true;

  const [address, prefix, extra] = lower.split("/");
  if (!address || extra !== undefined) return false;

  const isIpv4 = isValidIpv4(address);
  const isIpv6 = !isIpv4 && address.includes(":") && /^[0-9a-f:]+$/.test(address);
  if (!isIpv4 && !isIpv6) return false;

  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return false;

  const maxPrefix = isIpv4 ? 32 : 128;
  const prefixLength = Number(prefix);
  // Reject /0 (trust the entire internet) and out-of-range prefixes.
  return prefixLength >= 1 && prefixLength <= maxPrefix;
}

export function parseTrustProxySetting(
  raw: string | undefined,
): boolean | number | string {
  const value = raw?.trim();
  if (!value) return false;

  const lower = value.toLowerCase();
  if (["false", "0", "none", "true", "all", "*"].includes(lower)) {
    return false;
  }

  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    return hops >= 1 && hops <= 10 ? hops : false;
  }

  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0 || !entries.every(isValidProxyEntry)) {
    return false;
  }

  return entries.join(",");
}
