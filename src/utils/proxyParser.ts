import { ProxyItem } from "../types";

function makeId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `px-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Parses a single SOCKS5 line in any of the supported formats:
 * 1) socks5://user:pass@host:port#Name  (or socks://...)
 * 2) host:port:user:pass
 * 3) user:pass@host:port
 * 4) host:port
 */
/** `[2001:db8::1]` -> `2001:db8::1` (sing-box / reqwest expect a bare IPv6 host). */
export function stripIpv6Brackets(host: string): string {
  const trimmed = host.trim();
  return trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
}

const IPV4_CIDR_RE = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/;
const IPV6_CIDR_RE = /^[0-9a-f:.]*:[0-9a-f:.]*\/\d{1,3}$/i;

export function parseSingleProxy(
  rawLine: string,
  fallbackName?: string
): Omit<ProxyItem, "id"> | null {
  const line = rawLine.trim();
  if (!line || line.startsWith("#")) return null;

  // Format 1: URI scheme socks5:// or socks://
  if (/^socks5?h?:\/\//i.test(line)) {
    try {
      // Normalize to a non-special scheme: the URL parser still handles userinfo/host/port/hash,
      // but (unlike http://) does not drop port 80 as a "default" port.
      const normalized = line.replace(/^socks5?h?:\/\//i, "sweek://");
      const url = new URL(normalized);
      const host = stripIpv6Brackets(url.hostname.toLowerCase());
      const port = Number(url.port);
      if (!host || !port || port < 1 || port > 65535) return null;

      const username = url.username ? decodeURIComponent(url.username) : undefined;
      const password = url.password ? decodeURIComponent(url.password) : undefined;
      const hashName = url.hash ? decodeURIComponent(url.hash.slice(1)).trim() : "";
      const name = fallbackName?.trim() || hashName || `${host}:${port}`;

      return {
        name,
        protocol: "socks5",
        host,
        port,
        username,
        password,
      };
    } catch {
      return null;
    }
  }

  // Extract optional #Name suffix from non-URI formats too
  let body = line;
  let tagName = "";
  const hashIdx = line.indexOf("#");
  if (hashIdx > 0) {
    body = line.slice(0, hashIdx).trim();
    tagName = line.slice(hashIdx + 1).trim();
  }

  // Format 3: user:pass@host:port
  if (body.includes("@")) {
    const atIdx = body.lastIndexOf("@");
    const creds = body.slice(0, atIdx);
    const addr = body.slice(atIdx + 1);
    const colonAddr = addr.lastIndexOf(":");
    if (colonAddr <= 0) return null;

    const host = stripIpv6Brackets(addr.slice(0, colonAddr));
    const port = Number(addr.slice(colonAddr + 1).trim());
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;

    const colonCreds = creds.indexOf(":");
    const username = colonCreds >= 0 ? creds.slice(0, colonCreds) : creds;
    const password = colonCreds >= 0 ? creds.slice(colonCreds + 1) : undefined;

    return {
      name: fallbackName?.trim() || tagName || `${host}:${port}`,
      protocol: "socks5",
      host,
      port,
      username: username || undefined,
      password: password || undefined,
    };
  }

  // Format 2 & 4: host:port:user:pass  OR  host:port
  const parts = body.split(":");
  if (parts.length >= 2) {
    const host = parts[0].trim();
    const port = Number(parts[1].trim());
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;

    const username = parts.length >= 3 ? parts[2].trim() || undefined : undefined;
    // Join remaining parts in case password itself contains ':'
    const password = parts.length >= 4 ? parts.slice(3).join(":").trim() || undefined : undefined;

    return {
      name: fallbackName?.trim() || tagName || `${host}:${port}`,
      protocol: "socks5",
      host,
      port,
      username,
      password,
    };
  }

  return null;
}

/**
 * Parses one or multiple lines of proxy definitions.
 */
export function parseProxyInput(rawText: string, customName?: string): ProxyItem[] {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const result: ProxyItem[] = [];
  const isSingle = lines.length === 1;

  for (const line of lines) {
    const parsed = parseSingleProxy(line, isSingle ? customName : undefined);
    if (parsed) {
      result.push({
        ...parsed,
        id: makeId(),
      });
    }
  }
  return result;
}

/**
 * Cleans and splits domain/IP rule entries for Whitelist / Blacklist.
 * Supports single input, URLs (strips https:// and path), comma-separated or newline lists.
 */
export function parseRuleEntries(raw: string): string[] {
  const tokens = raw
    .split(/[\r\n,;\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const cleaned: string[] = [];
  for (let item of tokens) {
    item = item.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    const slashIdx = item.indexOf("/");
    // Preserve CIDR masks like 192.168.0.0/16 or fd00::/8, strip URL paths otherwise
    if (slashIdx > 0 && !IPV4_CIDR_RE.test(item) && !IPV6_CIDR_RE.test(item)) {
      item = item.slice(0, slashIdx);
    }
    // Drop userinfo and :port from domain / IPv4 entries (bare IPv6 contains many colons)
    const atIdx = item.lastIndexOf("@");
    if (atIdx >= 0) item = item.slice(atIdx + 1);
    if (item.startsWith("[")) {
      const end = item.indexOf("]");
      if (end > 0) item = item.slice(1, end);
    } else if ((item.match(/:/g) ?? []).length === 1) {
      item = item.replace(/:\d*$/, "");
    }
    item = item.toLowerCase().trim().replace(/\.+$/, "");
    if (item && item !== "*." && !cleaned.includes(item)) {
      cleaned.push(item);
    }
  }
  return cleaned;
}

export function formatSpeed(bytesPerSec: number): string {
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
