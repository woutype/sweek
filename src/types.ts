export type CaptureMode = "tun" | "system_proxy";
export type RoutingMode = "rule" | "global";
export type DnsServer = "cloudflare" | "google" | "system";
export type ThemeMode = "dark" | "light" | "system";
export type TabId = "dashboard" | "proxies" | "rules" | "requests" | "settings";
export type ConnectionState = "disconnected" | "connecting" | "connected";
export type HudPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";
export type ProxyProtocol =
  | "socks5"
  | "http"
  | "vless"
  | "vmess"
  | "trojan"
  | "shadowsocks";

export interface ConnectionEntry {
  id: string;
  host: string;
  port: string;
  network: string;
  inboundType: string;
  chains: string[];
  process: string;
  upload: number;
  download: number;
  start: string;
}

export interface ProxyItem {
  id: string;
  name: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
  // Advanced protocol fields (VLESS / VMess / Trojan / Shadowsocks / HTTP TLS)
  uuid?: string;
  method?: string;
  security?: "none" | "tls" | "reality";
  sni?: string;
  fingerprint?: string;
  flow?: string;
  publicKey?: string;
  shortId?: string;
  transport?: "tcp" | "ws" | "grpc" | "http";
  path?: string;
  hostHeader?: string;
  alpn?: string;
  insecure?: boolean;
  // Runtime test telemetry
  latencyMs?: number | null;
  speedMbps?: number | null;
  exitIp?: string | null;
  country?: string | null;
  countryCode?: string | null;
  udpSupported?: boolean | null;
  lastError?: string | null;
}

export interface AppSettings {
  captureMode: CaptureMode;
  routingMode: RoutingMode;
  localPort: number;
  dnsServer: DnsServer;
  lanBypass: boolean;
  blockQuic: boolean;
  blockAds: boolean;
  theme: ThemeMode;
  minimizeToTray: boolean;
  autostart: boolean;
  alwaysAdmin: boolean;
  globalHotkey: string | null;
  hudEnabled: boolean;
  hudPosition: HudPosition;
  hudAnimMs: number;
  hudStayMs: number;
  sidebarExpanded: boolean;
  lastTab: TabId;
  whitelist: string[];
  blacklist: string[];
  bypassApps: string[];
}

export interface AppData {
  proxies: ProxyItem[];
  activeProxyId: string | null;
  settings: AppSettings;
}

export interface ProxyTestResult {
  ok: boolean;
  latencyMs?: number | null;
  speedMbps?: number | null;
  exitIp?: string | null;
  country?: string | null;
  countryCode?: string | null;
  error?: string | null;
  udpSupported?: boolean | null;
}

export interface LeakCheckReport {
  ipv4Ok: boolean;
  ipv4?: string | null;
  country?: string | null;
  countryCode?: string | null;
  latencyMs?: number | null;
  ipv4Error?: string | null;
  ipv6Leaked: boolean;
  ipv6Addr?: string | null;
  systemDoh: string[];
}

export const DEFAULT_SETTINGS: AppSettings = {
  captureMode: "tun",
  routingMode: "rule",
  localPort: 10811,
  dnsServer: "cloudflare",
  lanBypass: true,
  blockQuic: true,
  blockAds: false,
  theme: "dark",
  minimizeToTray: true,
  autostart: false,
  alwaysAdmin: true,
  globalHotkey: null,
  hudEnabled: true,
  hudPosition: "bottom-right",
  hudAnimMs: 340,
  hudStayMs: 2700,
  sidebarExpanded: false,
  lastTab: "dashboard",
  whitelist: ["localhost", "127.0.0.1", "*.local"],
  blacklist: [],
  bypassApps: [],
};

export interface UpdateProgress {
  stage: "downloading" | "ready" | "installing" | "error";
  percent: number;
  message: string;
  version?: string;
}
