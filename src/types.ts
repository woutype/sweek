export type CaptureMode = "tun" | "system_proxy";
export type RoutingMode = "rule" | "global";
export type DnsServer = "cloudflare" | "google" | "system";
export type ThemeMode = "dark" | "light" | "system";
export type TabId = "dashboard" | "proxies" | "requests" | "settings";
export type ConnectionState = "disconnected" | "connecting" | "connected";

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
  protocol: "socks5";
  host: string;
  port: number;
  username?: string;
  password?: string;
  latencyMs?: number | null;
  speedMbps?: number | null;
  exitIp?: string | null;
  country?: string | null;
  countryCode?: string | null;
  lastError?: string | null;
}

export interface AppSettings {
  captureMode: CaptureMode;
  routingMode: RoutingMode;
  localPort: number;
  dnsServer: DnsServer;
  lanBypass: boolean;
  blockQuic: boolean;
  theme: ThemeMode;
  minimizeToTray: boolean;
  autostart: boolean;
  alwaysAdmin: boolean;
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
}

export const DEFAULT_SETTINGS: AppSettings = {
  captureMode: "tun",
  routingMode: "rule",
  localPort: 10808,
  dnsServer: "cloudflare",
  lanBypass: true,
  blockQuic: false,
  theme: "dark",
  minimizeToTray: true,
  autostart: false,
  alwaysAdmin: false,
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
