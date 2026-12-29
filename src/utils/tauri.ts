import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AppData,
  AppSettings,
  ConnectionEntry,
  ConnectionState,
  DEFAULT_SETTINGS,
  LeakCheckReport,
  ProxyItem,
  ProxyTestResult,
  UpdateProgress,
} from "../types";

const LOCAL_STORAGE_KEY = "sweek_app_data_v1";

export interface TrafficSample {
  up: number;
  down: number;
}

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function loadAppData(): Promise<AppData> {
  if (isTauriEnv()) {
    try {
      return await invoke<AppData>("load_state");
    } catch (err) {
      console.error("Failed to load state from Tauri:", err);
      throw err;
    }
  }
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) return JSON.parse(raw) as AppData;
  } catch {
    // ignore
  }
  return {
    proxies: [],
    activeProxyId: null,
    settings: DEFAULT_SETTINGS,
  };
}

export async function saveAppData(data: AppData): Promise<void> {
  if (isTauriEnv()) {
    try {
      await invoke("save_state", { data });
    } catch (err) {
      console.error("Failed to save state via Tauri:", err);
    }
    return;
  }
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore
  }
}

export async function startCore(proxy: ProxyItem, settings: AppSettings): Promise<void> {
  if (isTauriEnv()) {
    await invoke("start_core", { proxy, settings });
  }
}

export async function stopCore(): Promise<void> {
  if (isTauriEnv()) {
    await invoke("stop_core");
  }
}

export async function getCoreStatus(): Promise<number | null> {
  if (!isTauriEnv()) return null;
  try {
    return await invoke<number | null>("get_core_status");
  } catch {
    return null;
  }
}

export async function takeAutoConnect(): Promise<boolean> {
  if (!isTauriEnv()) return false;
  try {
    return await invoke<boolean>("take_auto_connect");
  } catch {
    return false;
  }
}

export async function relaunchAsAdmin(autoConnect: boolean): Promise<void> {
  if (isTauriEnv()) {
    await invoke("relaunch_as_admin", { autoConnect });
  }
}

export async function onCoreTraffic(
  handler: (sample: TrafficSample) => void
): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const unlisten = await listen<TrafficSample>("core-traffic", (event) => {
    handler(event.payload);
  });
  return unlisten;
}

export async function onCoreStopped(handler: () => void): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const unlisten = await listen("core-stopped", () => {
    handler();
  });
  return unlisten;
}

export async function fetchConnections(): Promise<ConnectionEntry[]> {
  if (!isTauriEnv()) return [];
  return await invoke<ConnectionEntry[]>("get_connections");
}

export async function closeAllConnections(): Promise<void> {
  if (isTauriEnv()) {
    await invoke("close_all_connections");
  }
}

export async function testProxyConnection(proxy: ProxyItem): Promise<ProxyTestResult> {
  if (isTauriEnv()) {
    return await invoke<ProxyTestResult>("test_proxy", { proxy });
  }
  await new Promise((r) => setTimeout(r, 450));
  return {
    ok: true,
    latencyMs: Math.floor(35 + Math.random() * 65),
    exitIp: proxy.host,
    country: "Preview Mode",
    countryCode: "XX",
  };
}

export async function checkCurrentIp(): Promise<ProxyTestResult> {
  if (isTauriEnv()) {
    return await invoke<ProxyTestResult>("check_ip");
  }
  await new Promise((r) => setTimeout(r, 400));
  return {
    ok: true,
    latencyMs: 42,
    exitIp: "127.0.0.1",
    country: "Browser Preview",
    countryCode: "XX",
  };
}

export async function runLeakCheck(): Promise<LeakCheckReport> {
  if (isTauriEnv()) {
    return await invoke<LeakCheckReport>("run_leak_check");
  }
  await new Promise((r) => setTimeout(r, 500));
  return {
    ipv4Ok: true,
    ipv4: "187.15.62.229",
    country: "Poland",
    countryCode: "PL",
    latencyMs: 42,
    ipv6Leaked: false,
    ipv6Addr: null,
    systemDoh: [],
  };
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriEnv()) {
    await invoke("open_external_url", { url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export async function fetchLogs(): Promise<string[]> {
  if (isTauriEnv()) {
    return await invoke<string[]>("get_logs");
  }
  return ["[Sweek] Режим предпросмотра в браузере"];
}

export async function logMessage(message: string): Promise<void> {
  if (isTauriEnv()) {
    await invoke("append_log", { message });
  }
}

export interface UpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseUrl: string;
  downloadUrl?: string | null;
  assetName?: string | null;
  notes?: string | null;
}

export async function checkForUpdate(): Promise<UpdateInfo | null> {
  if (!isTauriEnv()) return null;
  try {
    return await invoke<UpdateInfo>("check_update");
  } catch {
    return null;
  }
}

export async function installUpdate(downloadUrl: string, assetName: string): Promise<void> {
  if (isTauriEnv()) {
    await invoke("install_update", { downloadUrl, assetName });
  }
}

export async function updateTrayState(state: ConnectionState): Promise<void> {
  if (isTauriEnv()) {
    await invoke("update_tray_state", { state });
  }
}

export async function onTrayToggleConnect(handler: () => void): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const unlisten = await listen("tray-toggle-connect", () => {
    handler();
  });
  return unlisten;
}

export async function minimizeWindow(): Promise<void> {
  if (isTauriEnv()) {
    await getCurrentWindow().minimize();
  }
}

export async function toggleMaximizeWindow(): Promise<boolean> {
  if (isTauriEnv()) {
    const win = getCurrentWindow();
    await win.toggleMaximize();
    return await win.isMaximized();
  }
  return false;
}

export async function subscribeWindowState(
  onMaximizedChange: (maximized: boolean) => void,
  onFocusRestore: () => void
): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const win = getCurrentWindow();

  try {
    onMaximizedChange(await win.isMaximized());
  } catch {
    // ignore
  }

  let resizeTimer: number | null = null;
  const unlistenResize = await win.onResized(() => {
    if (resizeTimer) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(async () => {
      resizeTimer = null;
      try {
        onMaximizedChange(await win.isMaximized());
      } catch {
        // ignore
      }
    }, 90);
  });

  const unlistenFocus = await win.onFocusChanged(({ payload: focused }) => {
    if (focused) {
      onFocusRestore();
    }
  });

  return () => {
    if (resizeTimer) window.clearTimeout(resizeTimer);
    unlistenResize();
    unlistenFocus();
  };
}

export async function closeWindow(minimizeToTray: boolean): Promise<void> {
  if (isTauriEnv()) {
    if (minimizeToTray) {
      await invoke("hide_to_tray");
    } else {
      await getCurrentWindow().close();
    }
  }
}

export async function applyPendingUpdate(): Promise<void> {
  if (!isTauriEnv()) return;
  await invoke("apply_pending_update");
}

export async function onUpdateProgress(
  handler: (progress: UpdateProgress) => void
): Promise<() => void> {
  if (!isTauriEnv()) return () => {};
  const unlisten = await listen<UpdateProgress>("update-progress", (event) => {
    handler(event.payload);
  });
  return unlisten;
}

export async function setWindowCompactMode(
  compact: boolean,
  savedSize?: { width: number; height: number }
): Promise<{ width: number; height: number } | undefined> {
  if (!isTauriEnv()) return undefined;
  try {
    const [w, h] = await invoke<[number, number]>("set_compact_window", {
      compact,
      prevWidth: savedSize?.width ?? null,
      prevHeight: savedSize?.height ?? null,
    });
    return { width: w, height: h };
  } catch {
    return savedSize ?? { width: 920, height: 690 };
  }
}

export async function fetchSubscription(url: string): Promise<string> {
  if (isTauriEnv()) {
    return await invoke<string>("fetch_subscription", { url });
  }
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return await resp.text();
}

export async function listRunningProcesses(): Promise<string[]> {
  if (isTauriEnv()) {
    return await invoke<string[]>("list_running_processes");
  }
  return ["chrome", "discord", "firefox", "spotify", "telegram-desktop"];
}

export async function createDesktopShortcut(): Promise<string> {
  if (isTauriEnv()) {
    return await invoke<string>("create_desktop_shortcut");
  }
  return "Доступно в десктопном приложении Sweek";
}

export interface HudPayload {
  connected: boolean;
  loading?: boolean;
  overlay?: boolean;
  title: string;
  country?: string | null;
  latencyMs?: number | null;
  speedMbps?: number | null;
  position: string;
  preview: boolean;
  theme: "dark" | "light";
  animMs: number;
  stayMs: number;
}

export async function showHudNotification(payload: HudPayload): Promise<void> {
  if (isTauriEnv()) {
    await invoke("show_hud_notification", { payload });
  }
}

export async function hideHudPreview(): Promise<void> {
  if (isTauriEnv()) {
    await invoke("hide_hud_preview");
  }
}

export async function setGlobalHotkey(hotkey: string | null): Promise<void> {
  if (isTauriEnv()) {
    await invoke("set_global_hotkey", { hotkey });
  }
}
