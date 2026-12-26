import { ProxyItem, ProxyProtocol } from "../types";

function makeId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `px-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** `[2001:db8::1]` -> `2001:db8::1` (sing-box / reqwest expect a bare IPv6 host). */
export function stripIpv6Brackets(host: string): string {
  const trimmed = host.trim();
  return trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
}

const IPV4_CIDR_RE = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/;
const IPV6_CIDR_RE = /^[0-9a-f:.]*:[0-9a-f:.]*\/\d{1,3}$/i;

function decodeBase64Safe(input: string): string | null {
  try {
    const clean = input.trim().replace(/-/g, "+").replace(/_/g, "/");
    const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function protocolLabel(proto?: string): string {
  switch ((proto || "socks5").toLowerCase()) {
    case "vless":
      return "VLESS";
    case "vmess":
      return "VMess";
    case "trojan":
      return "Trojan";
    case "shadowsocks":
      return "SS";
    case "http":
      return "HTTP";
    default:
      return "SOCKS5";
  }
}

/**
 * Returns true when a line looks like a remote subscription URL (https://.../sub...)
 * rather than an HTTP/HTTPS proxy endpoint (http://user:pass@host:port).
 */
export function isSubscriptionUrl(rawLine: string): boolean {
  const line = rawLine.trim();
  if (!/^https?:\/\//i.test(line)) return false;
  try {
    const u = new URL(line);
    if (u.username || u.password) return false;
    // A subscription URL usually has a path or query and standard port (80/443 or omitted)
    const hasPathOrQuery = (u.pathname && u.pathname !== "/") || Boolean(u.search);
    return hasPathOrQuery;
  } catch {
    return false;
  }
}

function normalizeTransport(raw?: string | null): ProxyItem["transport"] {
  const v = (raw || "").toLowerCase();
  if (v === "ws" || v === "websocket") return "ws";
  if (v === "grpc") return "grpc";
  if (v === "http" || v === "h2") return "http";
  return "tcp";
}

function normalizeSecurity(raw?: string | null, fallback: ProxyItem["security"] = "none"): ProxyItem["security"] {
  const v = (raw || "").toLowerCase();
  if (v === "reality") return "reality";
  if (v === "tls" || v === "xtls") return "tls";
  if (v === "none") return "none";
  return fallback;
}

function parseVlessUri(line: string, fallbackName?: string): Omit<ProxyItem, "id"> | null {
  try {
    const normalized = line.replace(/^vless:\/\//i, "sweek://");
    const url = new URL(normalized);
    const host = stripIpv6Brackets(url.hostname.toLowerCase());
    const port = Number(url.port) || 443;
    const uuid = decodeURIComponent(url.username || "").trim();
    if (!host || !uuid || port < 1 || port > 65535) return null;

    const q = url.searchParams;
    const hashName = url.hash ? decodeURIComponent(url.hash.slice(1)).trim() : "";
    const security = normalizeSecurity(q.get("security"), q.get("pbk") ? "reality" : "none");
    const transport = normalizeTransport(q.get("type"));

    return {
      name: fallbackName?.trim() || hashName || `VLESS ${host}`,
      protocol: "vless",
      host,
      port,
      uuid,
      security,
      sni: q.get("sni") || q.get("serverName") || undefined,
      fingerprint: q.get("fp") || undefined,
      flow: q.get("flow") || undefined,
      publicKey: q.get("pbk") || undefined,
      shortId: q.get("sid") || undefined,
      transport,
      path: q.get("path") || q.get("serviceName") || undefined,
      hostHeader: q.get("host") || undefined,
      alpn: q.get("alpn") || undefined,
      insecure: q.get("allowInsecure") === "1" || q.get("insecure") === "1" || undefined,
    };
  } catch {
    return null;
  }
}

function parseVmessUri(line: string, fallbackName?: string): Omit<ProxyItem, "id"> | null {
  const payload = line.replace(/^vmess:\/\//i, "").trim();
  const decoded = decodeBase64Safe(payload);
  if (!decoded) return null;
  try {
    const obj = JSON.parse(decoded) as Record<string, unknown>;
    const host = stripIpv6Brackets(String(obj.add || obj.host || "").trim().toLowerCase());
    const port = Number(obj.port);
    const uuid = String(obj.id || "").trim();
    if (!host || !uuid || !Number.isInteger(port) || port < 1 || port > 65535) return null;

    const ps = String(obj.ps || "").trim();
    const tlsVal = String(obj.tls || "").toLowerCase();
    const security: ProxyItem["security"] =
      tlsVal === "tls" || tlsVal === "1" || tlsVal === "true" ? "tls" : "none";
    const transport = normalizeTransport(String(obj.net || "tcp"));

    return {
      name: fallbackName?.trim() || ps || `VMess ${host}`,
      protocol: "vmess",
      host,
      port,
      uuid,
      method: String(obj.scy || "auto"),
      security,
      sni: String(obj.sni || obj.host || "").trim() || undefined,
      fingerprint: String(obj.fp || "").trim() || undefined,
      transport,
      path: String(obj.path || "").trim() || undefined,
      hostHeader: String(obj.host || "").trim() || undefined,
      alpn: String(obj.alpn || "").trim() || undefined,
    };
  } catch {
    return null;
  }
}

function parseTrojanUri(line: string, fallbackName?: string): Omit<ProxyItem, "id"> | null {
  try {
    const normalized = line.replace(/^trojan:\/\//i, "sweek://");
    const url = new URL(normalized);
    const host = stripIpv6Brackets(url.hostname.toLowerCase());
    const port = Number(url.port) || 443;
    const password = decodeURIComponent(url.username || "").trim();
    if (!host || !password || port < 1 || port > 65535) return null;

    const q = url.searchParams;
    const hashName = url.hash ? decodeURIComponent(url.hash.slice(1)).trim() : "";
    const security = normalizeSecurity(q.get("security"), "tls");
    const transport = normalizeTransport(q.get("type"));

    return {
      name: fallbackName?.trim() || hashName || `Trojan ${host}`,
      protocol: "trojan",
      host,
      port,
      password,
      security,
      sni: q.get("sni") || q.get("peer") || undefined,
      fingerprint: q.get("fp") || undefined,
      transport,
      path: q.get("path") || q.get("serviceName") || undefined,
      hostHeader: q.get("host") || undefined,
      alpn: q.get("alpn") || undefined,
      insecure: q.get("allowInsecure") === "1" || q.get("insecure") === "1" || undefined,
    };
  } catch {
    return null;
  }
}

function parseShadowsocksUri(line: string, fallbackName?: string): Omit<ProxyItem, "id"> | null {
  try {
    let body = line.replace(/^ss:\/\//i, "").trim();
    let hashName = "";
    const hashIdx = body.indexOf("#");
    if (hashIdx >= 0) {
      hashName = decodeURIComponent(body.slice(hashIdx + 1)).trim();
      body = body.slice(0, hashIdx);
    }
    // Strip optional plugin query
    const queryIdx = body.indexOf("?");
    if (queryIdx >= 0) {
      body = body.slice(0, queryIdx);
    }

    let method = "";
    let password = "";
    let host = "";
    let port = 0;

    if (body.includes("@")) {
      const atIdx = body.lastIndexOf("@");
      const userPart = body.slice(0, atIdx);
      const addrPart = body.slice(atIdx + 1);
      const decodedUser = userPart.includes(":")
        ? decodeURIComponent(userPart)
        : decodeBase64Safe(userPart) || decodeURIComponent(userPart);
      const colonIdx = decodedUser.indexOf(":");
      if (colonIdx <= 0) return null;
      method = decodedUser.slice(0, colonIdx).trim();
      password = decodedUser.slice(colonIdx + 1);

      const addrColon = addrPart.lastIndexOf(":");
      if (addrColon <= 0) return null;
      host = stripIpv6Brackets(addrPart.slice(0, addrColon).toLowerCase());
      port = Number(addrPart.slice(addrColon + 1));
    } else {
      const decoded = decodeBase64Safe(body);
      if (!decoded || !decoded.includes("@")) return null;
      const atIdx = decoded.lastIndexOf("@");
      const creds = decoded.slice(0, atIdx);
      const addr = decoded.slice(atIdx + 1);
      const colonIdx = creds.indexOf(":");
      const addrColon = addr.lastIndexOf(":");
      if (colonIdx <= 0 || addrColon <= 0) return null;
      method = creds.slice(0, colonIdx).trim();
      password = creds.slice(colonIdx + 1);
      host = stripIpv6Brackets(addr.slice(0, addrColon).toLowerCase());
      port = Number(addr.slice(addrColon + 1));
    }

    if (!method || !host || !Number.isInteger(port) || port < 1 || port > 65535) return null;

    return {
      name: fallbackName?.trim() || hashName || `SS ${host}`,
      protocol: "shadowsocks",
      host,
      port,
      method,
      password,
    };
  } catch {
    return null;
  }
}

/**
 * Auto-detects and parses a single proxy line in any supported format:
 * - vless://..., vmess://..., trojan://..., ss://...
 * - socks5://..., socks://..., http://..., https://...
 * - host:port:user:pass  (e.g. 187.15.62.229:64113:FiL5xujZHnYY:UZ9SzwLxpWmd)
 * - user:pass@host:port
 * - host:port
 */
export function parseSingleProxy(
  rawLine: string,
  fallbackName?: string
): Omit<ProxyItem, "id"> | null {
  const line = rawLine.trim();
  if (!line || line.startsWith("#")) return null;

  if (/^vless:\/\//i.test(line)) return parseVlessUri(line, fallbackName);
  if (/^vmess:\/\//i.test(line)) return parseVmessUri(line, fallbackName);
  if (/^trojan:\/\//i.test(line)) return parseTrojanUri(line, fallbackName);
  if (/^ss:\/\//i.test(line)) return parseShadowsocksUri(line, fallbackName);

  // URI schemes: socks5://, socks://, http://, https://
  if (/^(socks5?h?|https?):\/\//i.test(line)) {
    if (isSubscriptionUrl(line)) return null;
    try {
      const isHttp = /^https?:\/\//i.test(line);
      const isHttps = /^https:\/\//i.test(line);
      const protocol: ProxyProtocol = isHttp ? "http" : "socks5";
      const normalized = line.replace(/^(socks5?h?|https?):\/\//i, "sweek://");
      const url = new URL(normalized);
      const host = stripIpv6Brackets(url.hostname.toLowerCase());
      const port = Number(url.port) || (isHttps ? 443 : isHttp ? 80 : 0);
      if (!host || !port || port < 1 || port > 65535) return null;

      const username = url.username ? decodeURIComponent(url.username) : undefined;
      const password = url.password ? decodeURIComponent(url.password) : undefined;
      const hashName = url.hash ? decodeURIComponent(url.hash.slice(1)).trim() : "";
      const name = fallbackName?.trim() || hashName || `${host}:${port}`;

      return {
        name,
        protocol,
        host,
        port,
        username,
        password,
        security: isHttps ? "tls" : undefined,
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

  // Format: user:pass@host:port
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

  // Format: host:port:user:pass  OR  host:port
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
 * Parses one or multiple lines of proxy definitions (also auto-decodes raw Base64 subscription blobs).
 */
export function parseProxyInput(rawText: string, customName?: string): ProxyItem[] {
  let source = rawText.trim();
  // If user pasted a raw base64 subscription payload without newlines
  if (
    source &&
    !source.includes("://") &&
    !source.includes(":") &&
    /^[A-Za-z0-9+/=_-]{24,}$/.test(source)
  ) {
    const decoded = decodeBase64Safe(source);
    if (decoded && decoded.includes("://")) {
      source = decoded;
    }
  }

  const lines = source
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
    if (slashIdx > 0 && !IPV4_CIDR_RE.test(item) && !IPV6_CIDR_RE.test(item)) {
      item = item.slice(0, slashIdx);
    }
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
