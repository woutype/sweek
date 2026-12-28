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

function decodeURIComponentSafe(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input.replace(/%[0-9A-Fa-f]{2}(?:%[0-9A-Fa-f]{2})*/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

function decodeBase64Safe(input: string): string | null {
  try {
    const clean = input.trim().replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
    const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    return null;
  }
}

/** `new URL()` percent-encodes non-ASCII hosts of custom schemes; convert those to punycode. */
function uriHost(hostname: string): string {
  const host = stripIpv6Brackets(hostname.toLowerCase());
  if (!host.includes("%")) return host;
  try {
    return new URL(`http://${decodeURIComponentSafe(host)}`).hostname;
  } catch {
    return "";
  }
}

function parsePortStrict(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > 65535) return null;
  return num;
}

function isValidHost(host: string): boolean {
  if (!host || host === "." || host === "..") return false;
  return /^[^\s/?#@[\]:]+$/.test(host);
}

function parseHostPort(addr: string): { host: string; port: number } | null {
  const trimmed = addr.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx <= 1 || trimmed[closeIdx + 1] !== ":") return null;
    const host = trimmed.slice(1, closeIdx).trim().toLowerCase();
    const port = parsePortStrict(trimmed.slice(closeIdx + 2));
    if (!host || /\s|[/?#@]/.test(host) || port === null) return null;
    return { host, port };
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx <= 0 || trimmed.indexOf(":", colonIdx + 1) !== -1) return null;
  const host = trimmed.slice(0, colonIdx).trim().toLowerCase();
  const port = parsePortStrict(trimmed.slice(colonIdx + 1));
  if (!isValidHost(host) || port === null) return null;
  return { host, port };
}

function parseQueryRaw(search: string): Map<string, string> {
  const map = new Map<string, string>();
  const raw = search.startsWith("?") ? search.slice(1) : search;
  if (!raw) return map;
  for (const pair of raw.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const key = decodeURIComponentSafe(eq >= 0 ? pair.slice(0, eq) : pair);
    const val = decodeURIComponentSafe(eq >= 0 ? pair.slice(eq + 1) : "");
    if (!map.has(key)) map.set(key, val);
  }
  return map;
}

function parseInsecureParam(q: Map<string, string>): boolean | undefined {
  const v = (q.get("allowInsecure") ?? q.get("insecure") ?? "").trim().toLowerCase();
  return v === "1" || v === "true" ? true : undefined;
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
    // A subscription URL usually has a path/query, or is a root https:// URL without explicit port
    const hasPathOrQuery = (u.pathname && u.pathname !== "/") || Boolean(u.search);
    if (hasPathOrQuery) return true;
    const authority = line.replace(/^https?:\/\//i, "").split(/[/?#]/)[0];
    const hasExplicitPort = /:\d+$/.test(authority);
    return u.protocol === "https:" && !u.port && !hasExplicitPort;
  } catch {
    return false;
  }
}

function normalizeTransport(
  raw?: string | null
):
  | { transport: ProxyItem["transport"]; unsupported?: undefined }
  | { transport?: undefined; unsupported: string } {
  const trimmed = (raw || "").trim();
  const v = trimmed.toLowerCase();
  if (!v || v === "tcp") return { transport: "tcp" };
  if (v === "ws" || v === "websocket") return { transport: "ws" };
  if (v === "grpc") return { transport: "grpc" };
  if (v === "http" || v === "h2") return { transport: "http" };
  return { unsupported: trimmed };
}

function unsupportedTransportError(transport: string): string {
  return `Неподдерживаемый транспорт "${transport}" (поддерживаются: tcp, ws, grpc, http)`;
}

export interface ParseSingleProxyResult {
  item: Omit<ProxyItem, "id"> | null;
  warnings: string[];
  error: string | null;
}

export interface ParseProxyInputResult {
  items: ProxyItem[];
  warnings: string[];
  errors: string[];
}

function normalizeSecurity(raw?: string | null, fallback: ProxyItem["security"] = "none"): ProxyItem["security"] {
  const v = (raw || "").toLowerCase();
  if (v === "reality") return "reality";
  if (v === "tls" || v === "xtls") return "tls";
  if (v === "none") return "none";
  return fallback;
}

function parseVlessUri(line: string, fallbackName?: string): ParseSingleProxyResult {
  try {
    const normalized = line.replace(/^vless:\/\//i, "sweek://");
    const url = new URL(normalized);
    const host = uriHost(url.hostname);
    const port = url.port !== "" ? parsePortStrict(url.port) : 443;
    const uuid = decodeURIComponentSafe(url.username || "").trim();
    if (!host || !uuid || port === null) return { item: null, warnings: [], error: null };

    const q = parseQueryRaw(url.search);
    const hashName = url.hash ? decodeURIComponentSafe(url.hash.slice(1)).trim() : "";
    const security = normalizeSecurity(q.get("security"), q.get("pbk") ? "reality" : "none");
    const trResult = normalizeTransport(q.get("type"));
    if (trResult.unsupported) {
      return { item: null, warnings: [], error: unsupportedTransportError(trResult.unsupported) };
    }
    const transport = trResult.transport;
    const path =
      transport === "grpc"
        ? q.get("serviceName") || q.get("path") || undefined
        : q.get("path") || q.get("serviceName") || undefined;

    return {
      item: {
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
        path,
        hostHeader: q.get("host") || undefined,
        alpn: q.get("alpn") || undefined,
        insecure: parseInsecureParam(q),
      },
      warnings: [],
      error: null,
    };
  } catch {
    return { item: null, warnings: [], error: null };
  }
}

function parseVmessUri(line: string, fallbackName?: string): ParseSingleProxyResult {
  let payload = line.replace(/^vmess:\/\//i, "").trim();
  let hashName = "";
  const hashIdx = payload.indexOf("#");
  if (hashIdx >= 0) {
    hashName = decodeURIComponentSafe(payload.slice(hashIdx + 1)).trim();
    payload = payload.slice(0, hashIdx);
  }
  const queryIdx = payload.indexOf("?");
  if (queryIdx >= 0) {
    payload = payload.slice(0, queryIdx);
  }

  const decoded = decodeBase64Safe(payload);
  if (!decoded) return { item: null, warnings: [], error: null };
  try {
    const obj = JSON.parse(decoded) as Record<string, unknown>;
    const host = stripIpv6Brackets(String(obj.add || obj.host || "").trim().toLowerCase());
    const port = parsePortStrict(String(obj.port ?? ""));
    const uuid = String(obj.id || "").trim();
    if (!host || !uuid || port === null) return { item: null, warnings: [], error: null };

    const ps = String(obj.ps || "").trim();
    const tlsVal = String(obj.tls || "").toLowerCase();
    const security: ProxyItem["security"] =
      tlsVal === "tls" || tlsVal === "1" || tlsVal === "true" ? "tls" : "none";
    const trResult = normalizeTransport(obj.net == null ? "" : String(obj.net));
    if (trResult.unsupported) {
      return { item: null, warnings: [], error: unsupportedTransportError(trResult.unsupported) };
    }
    const transport = trResult.transport;
    const rawPath =
      transport === "grpc"
        ? String(obj.serviceName || obj.path || "")
        : String(obj.path || obj.serviceName || "");

    return {
      item: {
        name: fallbackName?.trim() || ps || hashName || `VMess ${host}`,
        protocol: "vmess",
        host,
        port,
        uuid,
        method: String(obj.scy || "auto"),
        security,
        sni: String(obj.sni || obj.host || "").trim() || undefined,
        fingerprint: String(obj.fp || "").trim() || undefined,
        transport,
        path: rawPath.trim() || undefined,
        hostHeader: String(obj.host || "").trim() || undefined,
        alpn: String(obj.alpn || "").trim() || undefined,
      },
      warnings: [],
      error: null,
    };
  } catch {
    return { item: null, warnings: [], error: null };
  }
}

function parseTrojanUri(line: string, fallbackName?: string): ParseSingleProxyResult {
  try {
    const normalized = line.replace(/^trojan:\/\//i, "sweek://");
    const url = new URL(normalized);
    const host = uriHost(url.hostname);
    const port = url.port !== "" ? parsePortStrict(url.port) : 443;
    const rawUser = decodeURIComponentSafe(url.username || "");
    const rawPass = decodeURIComponentSafe(url.password || "");
    const password = url.password ? `${rawUser}:${rawPass}` : rawUser;
    if (!host || !password.trim() || port === null) return { item: null, warnings: [], error: null };

    const q = parseQueryRaw(url.search);
    const hashName = url.hash ? decodeURIComponentSafe(url.hash.slice(1)).trim() : "";
    const security = normalizeSecurity(q.get("security"), q.get("pbk") ? "reality" : "tls");
    const trResult = normalizeTransport(q.get("type"));
    if (trResult.unsupported) {
      return { item: null, warnings: [], error: unsupportedTransportError(trResult.unsupported) };
    }
    const transport = trResult.transport;
    const path =
      transport === "grpc"
        ? q.get("serviceName") || q.get("path") || undefined
        : q.get("path") || q.get("serviceName") || undefined;

    return {
      item: {
        name: fallbackName?.trim() || hashName || `Trojan ${host}`,
        protocol: "trojan",
        host,
        port,
        password,
        security,
        sni: q.get("sni") || q.get("peer") || undefined,
        fingerprint: q.get("fp") || undefined,
        publicKey: q.get("pbk") || undefined,
        shortId: q.get("sid") || undefined,
        transport,
        path,
        hostHeader: q.get("host") || undefined,
        alpn: q.get("alpn") || undefined,
        insecure: parseInsecureParam(q),
      },
      warnings: [],
      error: null,
    };
  } catch {
    return { item: null, warnings: [], error: null };
  }
}

function parseShadowsocksUri(line: string, fallbackName?: string): ParseSingleProxyResult {
  try {
    let body = line.replace(/^ss:\/\//i, "").trim();
    let hashName = "";
    const hashIdx = body.indexOf("#");
    if (hashIdx >= 0) {
      hashName = decodeURIComponentSafe(body.slice(hashIdx + 1)).trim();
      body = body.slice(0, hashIdx);
    }

    let method = "";
    let password = "";
    let host = "";
    let port: number | null = null;
    let queryPart = "";

    if (body.includes("@")) {
      const atIdx = body.lastIndexOf("@");
      const userPart = body.slice(0, atIdx);
      let addrPart = body.slice(atIdx + 1);
      const queryIdx = addrPart.indexOf("?");
      if (queryIdx >= 0) {
        queryPart = addrPart.slice(queryIdx);
        addrPart = addrPart.slice(0, queryIdx);
      }
      addrPart = addrPart.replace(/\/+$/, "");

      const decodedUserPart = decodeURIComponentSafe(userPart);
      const decodedUser = userPart.includes(":")
        ? decodedUserPart
        : decodeBase64Safe(decodedUserPart) || decodedUserPart;
      const colonIdx = decodedUser.indexOf(":");
      if (colonIdx <= 0) return { item: null, warnings: [], error: null };
      method = decodedUser.slice(0, colonIdx).trim();
      password = decodedUser.slice(colonIdx + 1);

      const hp = parseHostPort(addrPart);
      if (!hp) return { item: null, warnings: [], error: null };
      host = hp.host;
      port = hp.port;
    } else {
      const queryIdx = body.indexOf("?");
      if (queryIdx >= 0) {
        queryPart = body.slice(queryIdx);
        body = body.slice(0, queryIdx);
      }
      body = body.replace(/\/+$/, "");
      const decoded = decodeBase64Safe(body);
      if (!decoded || !decoded.includes("@")) return { item: null, warnings: [], error: null };
      const atIdx = decoded.lastIndexOf("@");
      const creds = decoded.slice(0, atIdx);
      const addr = decoded.slice(atIdx + 1).replace(/\/+$/, "");
      const colonIdx = creds.indexOf(":");
      if (colonIdx <= 0) return { item: null, warnings: [], error: null };
      method = creds.slice(0, colonIdx).trim();
      password = creds.slice(colonIdx + 1);

      const hp = parseHostPort(addr);
      if (!hp) return { item: null, warnings: [], error: null };
      host = hp.host;
      port = hp.port;
    }

    if (!method || !host || port === null) return { item: null, warnings: [], error: null };

    const warnings: string[] = [];
    if (queryPart) {
      const q = parseQueryRaw(queryPart);
      const pluginRaw = (q.get("plugin") ?? "").trim();
      if (pluginRaw) {
        const pluginName = pluginRaw.split(";")[0].trim() || pluginRaw;
        warnings.push(
          `Shadowsocks-плагин "${pluginName}" не поддерживается и будет проигнорирован`
        );
      }
    }

    return {
      item: {
        name: fallbackName?.trim() || hashName || `SS ${host}`,
        protocol: "shadowsocks",
        host,
        port,
        method,
        password,
      },
      warnings,
      error: null,
    };
  } catch {
    return { item: null, warnings: [], error: null };
  }
}

/**
 * Auto-detects and parses a single proxy line in any supported format:
 * - vless://..., vmess://..., trojan://..., ss://...
 * - socks5://..., socks://..., http://..., https://...
 * - [ipv6]:port(:user:pass), user:pass@[ipv6]:port
 * - host:port:user:pass  (e.g. 187.15.62.229:64113:FiL5xujZHnYY:UZ9SzwLxpWmd)
 * - user:pass@host:port
 * - host:port
 */
function isDottedOrIpHost(host: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  return host.includes(".") && !host.startsWith(".") && !host.endsWith(".");
}

export function parseSingleProxyDetailed(
  rawLine: string,
  fallbackName?: string
): ParseSingleProxyResult {
  const line = rawLine.replace(/^\uFEFF/, "").trim();
  if (!line || line.startsWith("#") || line.startsWith("//") || line.startsWith(";")) {
    return { item: null, warnings: [], error: null };
  }

  if (/^vless:\/\//i.test(line)) return parseVlessUri(line, fallbackName);
  if (/^vmess:\/\//i.test(line)) return parseVmessUri(line, fallbackName);
  if (/^trojan:\/\//i.test(line)) return parseTrojanUri(line, fallbackName);
  if (/^ss:\/\//i.test(line)) return parseShadowsocksUri(line, fallbackName);

  // URI schemes: socks5://, socks://, http://, https://
  if (/^(socks5?h?|https?):\/\//i.test(line)) {
    if (isSubscriptionUrl(line)) return { item: null, warnings: [], error: null };
    try {
      const isHttp = /^https?:\/\//i.test(line);
      const isHttps = /^https:\/\//i.test(line);
      const protocol: ProxyProtocol = isHttp ? "http" : "socks5";
      const normalized = line.replace(/^(socks5?h?|https?):\/\//i, "sweek://");
      const url = new URL(normalized);
      const host = uriHost(url.hostname);
      const port =
        url.port !== ""
          ? parsePortStrict(url.port)
          : isHttps
            ? 443
            : isHttp
              ? 80
              : null;
      if (!host || port === null) return { item: null, warnings: [], error: null };

      let username = url.username ? decodeURIComponentSafe(url.username) : undefined;
      let password = url.password ? decodeURIComponentSafe(url.password) : undefined;
      // v2rayN exports `socks://BASE64(user:pass)@host:port`.
      if (/^socks:\/\//i.test(line) && username && password === undefined) {
        const decoded = decodeBase64Safe(username);
        const pair = decoded ? /^([\x21-\x39\x3b-\x7e]+):([\x20-\x7e]+)$/.exec(decoded) : null;
        if (pair) {
          username = pair[1];
          password = pair[2];
        }
      }
      const hashName = url.hash ? decodeURIComponentSafe(url.hash.slice(1)).trim() : "";
      const name = fallbackName?.trim() || hashName || `${host}:${port}`;

      return {
        item: {
          name,
          protocol,
          host,
          port,
          username,
          password,
          security: isHttps ? "tls" : undefined,
        },
        warnings: [],
        error: null,
      };
    } catch {
      return { item: null, warnings: [], error: null };
    }
  }

  // Extract optional #Name suffix from non-URI formats too
  let body = line;
  let tagName = "";
  // `#` before the last `@` belongs to the password when a real endpoint follows that `@`.
  const lastAt = line.lastIndexOf("@");
  const tagSearchFrom =
    lastAt > 0 && parseHostPort(line.slice(lastAt + 1).split("#")[0]) ? lastAt : 0;
  const hashIdx = line.indexOf("#", tagSearchFrom);
  if (hashIdx > 0) {
    body = line.slice(0, hashIdx).trim();
    tagName = decodeURIComponentSafe(line.slice(hashIdx + 1)).trim();
  }

  // Format: [ipv6]:port(:user:pass)
  if (body.startsWith("[")) {
    const m = /^\[([^\]]+)\]:(\d+)(?::([^:]*)(?::(.*))?)?$/.exec(body);
    if (!m) return { item: null, warnings: [], error: null };
    const host = m[1].trim().toLowerCase();
    const port = parsePortStrict(m[2]);
    if (!host || /\s|[/?#@]/.test(host) || port === null) {
      return { item: null, warnings: [], error: null };
    }
    const username = m[3]?.trim() || undefined;
    const password = m[4]?.trim() || undefined;
    return {
      item: {
        name: fallbackName?.trim() || tagName || `${host}:${port}`,
        protocol: "socks5",
        host,
        port,
        username,
        password,
      },
      warnings: [],
      error: null,
    };
  }

  const atIdx = body.lastIndexOf("@");
  const atEndpoint = atIdx >= 0 ? parseHostPort(body.slice(atIdx + 1)) : null;

  // Format: host:port:user:pass  OR  host:port
  const parts = body.split(":");
  if (parts.length >= 2) {
    const host = parts[0].trim();
    const port = parsePortStrict(parts[1]);
    // If `@host:port` is also valid at the end, disambiguate `user:1234:pass@1.2.3.4:1080`
    // from `187.15.62.229:64113:myuser:p@ss:123`.
    const preferAtFormat =
      atEndpoint !== null &&
      (!isDottedOrIpHost(host) ||
        (parts.length >= 3 && parts[2].includes("@")) ||
        (isDottedOrIpHost(atEndpoint.host) && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)));

    if (!preferAtFormat && host && !host.includes("@") && isValidHost(host) && port !== null) {
      const username = parts.length >= 3 ? parts[2].trim() || undefined : undefined;
      // Join remaining parts in case password itself contains ':'
      const password = parts.length >= 4 ? parts.slice(3).join(":").trim() || undefined : undefined;
      return {
        item: {
          name: fallbackName?.trim() || tagName || `${host}:${port}`,
          protocol: "socks5",
          host,
          port,
          username,
          password,
        },
        warnings: [],
        error: null,
      };
    }
  }

  // Format: user:pass@host:port  OR  user:pass@[ipv6]:port
  if (atIdx >= 0 && atEndpoint) {
    const creds = body.slice(0, atIdx);
    const colonCreds = creds.indexOf(":");
    const username = colonCreds >= 0 ? creds.slice(0, colonCreds) : creds;
    const password = colonCreds >= 0 ? creds.slice(colonCreds + 1) : undefined;

    return {
      item: {
        name: fallbackName?.trim() || tagName || `${atEndpoint.host}:${atEndpoint.port}`,
        protocol: "socks5",
        host: atEndpoint.host,
        port: atEndpoint.port,
        username: username || undefined,
        password: password || undefined,
      },
      warnings: [],
      error: null,
    };
  }

  return { item: null, warnings: [], error: null };
}

/**
 * Auto-detects and parses a single proxy line in any supported format:
 * - vless://..., vmess://..., trojan://..., ss://...
 * - socks5://..., socks://..., http://..., https://...
 * - [ipv6]:port(:user:pass), user:pass@[ipv6]:port
 * - host:port:user:pass  (e.g. 187.15.62.229:64113:FiL5xujZHnYY:UZ9SzwLxpWmd)
 * - user:pass@host:port
 * - host:port
 */
export function parseSingleProxy(
  rawLine: string,
  fallbackName?: string
): Omit<ProxyItem, "id"> | null {
  return parseSingleProxyDetailed(rawLine, fallbackName).item;
}

function parseLinesToProxiesDetailed(
  text: string,
  customName?: string
): ParseProxyInputResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\uFEFF/, "").trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("//") && !l.startsWith(";"));

  const items: ProxyItem[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const isSingle = lines.length === 1;

  for (const line of lines) {
    const parsed = parseSingleProxyDetailed(line, isSingle ? customName : undefined);
    if (parsed.item) {
      items.push({
        ...parsed.item,
        id: makeId(),
      });
    }
    for (const w of parsed.warnings) {
      if (!warnings.includes(w)) warnings.push(w);
    }
    if (parsed.error && !errors.includes(parsed.error)) {
      errors.push(parsed.error);
    }
  }
  return { items, warnings, errors };
}

/**
 * Parses one or multiple lines of proxy definitions with warnings and explicit rejection errors.
 */
export function parseProxyInputDetailed(
  rawText: string,
  customName?: string
): ParseProxyInputResult {
  const source = rawText.replace(/^\uFEFF/, "").trim();
  if (!source) return { items: [], warnings: [], errors: [] };

  const compact = source.replace(/\s+/g, "");
  // If user pasted a raw or multiline Base64 subscription payload
  if (
    compact &&
    !source.includes("://") &&
    !source.includes(":") &&
    /^[A-Za-z0-9+/=_-]{16,}$/.test(compact)
  ) {
    const decoded = decodeBase64Safe(compact);
    if (decoded) {
      const decodedResult = parseLinesToProxiesDetailed(decoded, customName);
      if (decodedResult.items.length > 0 || decodedResult.errors.length > 0) {
        return decodedResult;
      }
    }
  }

  return parseLinesToProxiesDetailed(source, customName);
}

/**
 * Parses one or multiple lines of proxy definitions (also auto-decodes raw/multiline Base64 subscription blobs).
 */
export function parseProxyInput(rawText: string, customName?: string): ProxyItem[] {
  return parseProxyInputDetailed(rawText, customName).items;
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
    const atIdx = item.lastIndexOf("@");
    if (atIdx >= 0) item = item.slice(atIdx + 1);

    if (item.startsWith("[")) {
      const end = item.indexOf("]");
      if (end > 0) {
        const inner = item.slice(1, end);
        const rest = item.slice(end + 1).split(/[?#]/)[0];
        const cidrMatch = /^\/(\d{1,3})$/.exec(rest);
        item = cidrMatch ? `${inner}/${cidrMatch[1]}` : inner;
      }
    } else {
      item = item.split(/[?#]/)[0];
      const slashIdx = item.indexOf("/");
      if (slashIdx > 0 && !IPV4_CIDR_RE.test(item) && !IPV6_CIDR_RE.test(item)) {
        item = item.slice(0, slashIdx);
      }
      if ((item.match(/:/g) ?? []).length === 1) {
        item = item.replace(/:\d*$/, "");
      }
    }

    item = item.toLowerCase().trim().replace(/\.+$/, "");
    if (item && item !== "*" && item !== "*." && !cleaned.includes(item)) {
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
