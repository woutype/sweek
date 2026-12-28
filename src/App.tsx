import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppData,
  AppSettings,
  ConnectionState,
  DEFAULT_SETTINGS,
  ProxyItem,
  ProxyTestResult,
  TabId,
  UpdateProgress,
} from "./types";
import { AnimatedModal } from "./components/AnimatedModal";
import { CloseIcon, SettingsIcon } from "./components/Icons";
import { TitleBar } from "./components/TitleBar";
import { Sidebar } from "./components/Sidebar";
import { Dashboard } from "./pages/Dashboard";
import { Proxies } from "./pages/Proxies";
import { Rules } from "./pages/Rules";
import { Requests } from "./pages/Requests";
import { Settings } from "./pages/Settings";
import {
  applyPendingUpdate,
  checkForUpdate,
  closeWindow,
  getCoreStatus,
  installUpdate,
  loadAppData,
  minimizeWindow,
  onCoreStopped,
  onTrayToggleConnect,
  onUpdateProgress,
  relaunchAsAdmin,
  saveAppData,
  setWindowCompactMode,
  showHudNotification,
  startCore,
  stopCore,
  subscribeWindowState,
  takeAutoConnect,
  testProxyConnection,
  toggleMaximizeWindow,
  updateTrayState,
} from "./utils/tauri";
import {
  disposeTrafficListener,
  ensureTrafficListener,
  resetTotalTraffic,
  setLiveStatsHidden,
  syncLiveStatsConnection,
} from "./utils/liveStats";

const THEME_CACHE_KEY = "sweek_theme_cache";

type ToastType = "error" | "success" | "info";

const TOAST_STYLES: Record<ToastType, string> = {
  error: "bg-[#2a1618] text-[var(--danger)] border-t-2 border-[var(--danger-border-top)]",
  success: "bg-[#14261e] text-[var(--success)] border-t-2 border-[var(--success-border)]",
  info: "bg-[var(--bg-control-active)] text-[var(--text-primary)] border-t-2 border-[var(--border-top-strong)]",
};

/** Everything that affects the generated sing-box config; a change triggers a hot reload. */
function computeCoreConfigSignature(data: AppData): string {
  const proxy = data.proxies.find((p) => p.id === data.activeProxyId);
  if (!proxy) return "";
  const s = data.settings;
  return JSON.stringify({
    proxyId: proxy.id,
    protocol: proxy.protocol,
    host: proxy.host,
    port: proxy.port,
    user: proxy.username,
    pass: proxy.password,
    uuid: proxy.uuid,
    method: proxy.method,
    security: proxy.security,
    sni: proxy.sni,
    fp: proxy.fingerprint,
    flow: proxy.flow,
    pbk: proxy.publicKey,
    sid: proxy.shortId,
    tr: proxy.transport,
    path: proxy.path,
    hh: proxy.hostHeader,
    alpn: proxy.alpn,
    insecure: proxy.insecure,
    capture: s.captureMode,
    routing: s.routingMode,
    portLocal: s.localPort,
    dns: s.dnsServer,
    lan: s.lanBypass,
    quic: s.blockQuic,
    ads: s.blockAds,
    wl: s.whitelist,
    bl: s.blacklist,
    apps: s.bypassApps,
  });
}

const TAB_META: Record<TabId, { title: string; subtitle: string }> = {
  dashboard: { title: "Главная", subtitle: "Панель управления Sweek" },
  proxies: { title: "Прокси", subtitle: "Серверы и подписки" },
  rules: { title: "Правила", subtitle: "Списки, приложения и фильтры" },
  requests: { title: "Запросы", subtitle: "Активные соединения через прокси" },
  settings: { title: "Настройки", subtitle: "Сеть, уведомления и система" },
};

function sanitizeAppData(raw: Partial<AppData> | null | undefined): AppData {
  const rawSettings = (raw?.settings ?? {}) as Partial<AppSettings>;
  const validTab: TabId =
    rawSettings.lastTab === "proxies" ||
    rawSettings.lastTab === "rules" ||
    rawSettings.lastTab === "requests" ||
    rawSettings.lastTab === "settings"
      ? rawSettings.lastTab
      : "dashboard";

  const proxies = Array.isArray(raw?.proxies) ? raw.proxies : [];
  const rawPort = Number(rawSettings.localPort);
  const localPort =
    Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535
      ? rawPort
      : DEFAULT_SETTINGS.localPort;

  const activeProxyId =
    typeof raw?.activeProxyId === "string" && proxies.some((p) => p.id === raw.activeProxyId)
      ? raw.activeProxyId
      : null;

  return {
    proxies,
    activeProxyId,
    settings: {
      ...DEFAULT_SETTINGS,
      ...rawSettings,
      localPort,
      lastTab: validTab,
      whitelist: Array.isArray(rawSettings.whitelist)
        ? rawSettings.whitelist
        : [...DEFAULT_SETTINGS.whitelist],
      blacklist: Array.isArray(rawSettings.blacklist) ? rawSettings.blacklist : [],
      bypassApps: Array.isArray(rawSettings.bypassApps) ? rawSettings.bypassApps : [],
    },
  };
}

function applyDocumentTheme(theme: AppSettings["theme"]) {
  const root = document.documentElement;
  const isLight =
    theme === "light" ||
    (theme === "system" && window.matchMedia("(prefers-color-scheme: light)").matches);
  root.classList.toggle("light", isLight);
  root.classList.toggle("dark", !isLight);
}

// Apply cached theme immediately before first paint to prevent theme flash
try {
  const cachedTheme = localStorage.getItem(THEME_CACHE_KEY) as AppSettings["theme"] | null;
  if (cachedTheme) {
    applyDocumentTheme(cachedTheme);
  }
} catch {
  // ignore
}

export function App() {
  const [loaded, setLoaded] = useState(false);
  const [data, setData] = useState<AppData>({
    proxies: [],
    activeProxyId: null,
    settings: DEFAULT_SETTINGS,
  });

  const [isMaximized, setIsMaximized] = useState(false);
  const [isSettling, setIsSettling] = useState(false);
  const [windowExiting, setWindowExiting] = useState(false);
  const settleTimerRef = useRef<number | null>(null);

  const [connectionState, setConnectionState] = useState<ConnectionState>("disconnected");

  const [toast, setToast] = useState<{
    text: string;
    type: ToastType;
    closing: boolean;
  } | null>(null);
  const [portConflict, setPortConflict] = useState<{ port: number; suggested: number } | null>(
    null
  );
  const toastTimerRef = useRef<number | null>(null);
  const toastCloseTimerRef = useRef<number | null>(null);
  const [testingIds, setTestingIds] = useState<Record<string, boolean>>({});
  const testingIdsRef = useRef<Set<string>>(new Set());
  const [compactMode, setCompactMode] = useState(false);
  const [compactMorphing, setCompactMorphing] = useState(false);
  const savedWindowSizeRef = useRef<{ width: number; height: number } | undefined>(undefined);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const updateVersionRef = useRef<string | undefined>(undefined);
  const reloadCoreTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const windowRestoreTimerRef = useRef<number | null>(null);
  const compactTimerRef = useRef<number | null>(null);
  const toggleConnectRef = useRef<() => void>(() => {});
  const latestDataRef = useRef<AppData>(data);
  const connectionStateRef = useRef<ConnectionState>("disconnected");
  const setConnState = useCallback((next: ConnectionState) => {
    connectionStateRef.current = next;
    setConnectionState(next);
  }, []);
  /** Serializes startCore / stopCore lifecycle transitions in strict FIFO order. */
  const coreQueueRef = useRef<Promise<void>>(Promise.resolve());
  /** Incremented on every connect/disconnect/hot-reload/switch-while-connecting; stale async steps bail out. */
  const connectAttemptRef = useRef(0);
  const startupPromiseRef = useRef<Promise<[AppData, number | null, boolean]> | null>(null);
  const autoConnectConsumedRef = useRef(false);

  const enqueueCoreOp = useCallback((task: () => Promise<void>): Promise<void> => {
    const next = coreQueueRef.current.then(task, task);
    coreQueueRef.current = next;
    return next;
  }, []);

  /** Set when state failed to load: saving would overwrite the user's data with defaults. */
  const persistBlockedRef = useRef(false);
  /** Serializes saveAppData writes in strict FIFO order, always reading latestDataRef when executed. */
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());

  const persist = useCallback((): Promise<void> => {
    const run = async () => {
      if (persistBlockedRef.current) return;
      await saveAppData(latestDataRef.current);
    };
    const next = persistQueueRef.current.then(run, run);
    persistQueueRef.current = next;
    return next;
  }, []);

  const flushPersistence = useCallback(async () => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await persist();
  }, [persist]);

  const showToast = useCallback((text: string, type: ToastType = "error") => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    if (toastCloseTimerRef.current) {
      window.clearTimeout(toastCloseTimerRef.current);
      toastCloseTimerRef.current = null;
    }
    setToast({ text, type, closing: false });
    toastTimerRef.current = window.setTimeout(() => {
      if (toastCloseTimerRef.current) window.clearTimeout(toastCloseTimerRef.current);
      setToast((prev) => (prev ? { ...prev, closing: true } : null));
      toastCloseTimerRef.current = window.setTimeout(() => {
        toastCloseTimerRef.current = null;
        setToast(null);
      }, 160);
    }, 5200);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    if (toastCloseTimerRef.current) window.clearTimeout(toastCloseTimerRef.current);
    setToast((prev) => (prev ? { ...prev, closing: true } : null));
    toastCloseTimerRef.current = window.setTimeout(() => {
      toastCloseTimerRef.current = null;
      setToast(null);
    }, 160);
  }, []);

  const handleCoreStartError = useCallback(
    (err: unknown) => {
      const msg = String(err);
      if (msg === "NEEDS_ELEVATION") {
        void flushPersistence()
          .catch(() => {})
          .then(() => relaunchAsAdmin(true))
          .catch((e) => showToast(String(e)));
        return;
      }
      if (msg.startsWith("PORT_IN_USE:")) {
        const parts = msg.split(":");
        const port = Number(parts[1]) || 10808;
        const suggested = Number(parts[2]) || 10809;
        setPortConflict({ port, suggested });
        return;
      }
      showToast(msg);
    },
    [flushPersistence, showToast]
  );

  /** Updates React state AND schedules debounced atomic write to disk without side effects in updater. */
  const mutateAndPersist = useCallback((updater: (prev: AppData) => AppData) => {
    const next = updater(latestDataRef.current);
    latestDataRef.current = next;
    setData(next);
    try {
      localStorage.setItem(THEME_CACHE_KEY, next.settings.theme);
    } catch {
      // ignore
    }
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void persist();
    }, 300);
  }, [persist]);

  const triggerShellSettle = () => {
    setIsSettling(true);
    if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null;
      setIsSettling(false);
    }, 230);
  };

  // Load persisted state from disk and sync live core status on startup (StrictMode-safe)
  useEffect(() => {
    let disposed = false;
    let autoConnectTimer: number | null = null;

    if (!startupPromiseRef.current) {
      startupPromiseRef.current = Promise.all([
        loadAppData(),
        getCoreStatus(),
        takeAutoConnect(),
      ]);
    }

    void startupPromiseRef.current
      .then(([loadedData, startedAtMs, autoConnect]) => {
        if (disposed) return;
        const hydrated = sanitizeAppData(loadedData);
        latestDataRef.current = hydrated;
        applyDocumentTheme(hydrated.settings.theme);
        try {
          localStorage.setItem(THEME_CACHE_KEY, hydrated.settings.theme);
        } catch {
          // ignore
        }
        if (startedAtMs != null) {
          // The running core already uses this config: don't hot-reload it on hydration.
          prevSignatureRef.current = computeCoreConfigSignature(hydrated);
          syncLiveStatsConnection("connected", startedAtMs);
          setConnState("connected");
        }
        setData(hydrated);
        setLoaded(true);

        if (
          autoConnect &&
          !autoConnectConsumedRef.current &&
          startedAtMs == null &&
          hydrated.activeProxyId
        ) {
          autoConnectTimer = window.setTimeout(() => {
            autoConnectTimer = null;
            if (disposed || autoConnectConsumedRef.current) return;
            autoConnectConsumedRef.current = true;
            toggleConnectRef.current();
          }, 120);
        }
      })
      .catch((err) => {
        if (disposed) return;
        console.error("Failed to initialize app state:", err);
        const fallback = sanitizeAppData(null);
        persistBlockedRef.current = true;
        showToast(`Не удалось загрузить настройки, изменения не будут сохранены: ${String(err)}`);
        latestDataRef.current = fallback;
        applyDocumentTheme(fallback.settings.theme);
        setData(fallback);
        setLoaded(true);
      });

    return () => {
      disposed = true;
      if (autoConnectTimer !== null) {
        window.clearTimeout(autoConnectTimer);
      }
    };
  }, []);

  // Automatic GitHub Releases update check on launch (if online)
  useEffect(() => {
    if (!loaded) return;
    let unlistenUpdate: (() => void) | undefined;
    let cancelled = false;

    void onUpdateProgress((progress) => {
      if (cancelled) return;
      setUpdateProgress({
        ...progress,
        version: updateVersionRef.current,
      });
    }).then((fn) => {
      if (cancelled) fn();
      else unlistenUpdate = fn;
    });

    const timer = window.setTimeout(() => {
      void checkForUpdate().then((info) => {
        if (cancelled) return;
        if (info?.hasUpdate && info.downloadUrl && info.assetName) {
          updateVersionRef.current = info.latestVersion;
          setUpdateProgress({
            stage: "downloading",
            percent: 0,
            message: `Найдено обновление v${info.latestVersion} — подготовка загрузки...`,
            version: info.latestVersion,
          });
          void installUpdate(info.downloadUrl, info.assetName).catch((err) => {
            if (cancelled) return;
            setUpdateProgress({
              stage: "error",
              percent: 0,
              message: `Ошибка автообновления: ${String(err)}`,
              version: info.latestVersion,
            });
          });
        }
      });
    }, 2500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      unlistenUpdate?.();
    };
  }, [loaded]);

  // Flush latest state on window unload as extra safety net
  useEffect(() => {
    const onBeforeUnload = () => {
      if (loaded) {
        void persist();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [loaded, persist]);

  // Track window maximize/restore and tray focus restore
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let disposed = false;
    void subscribeWindowState(
      (max) => {
        setIsMaximized((prev) => {
          if (prev !== max) {
            triggerShellSettle();
          }
          return max;
        });
      },
      () => {
        if (closeTimerRef.current) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        if (windowRestoreTimerRef.current) {
          window.clearTimeout(windowRestoreTimerRef.current);
          windowRestoreTimerRef.current = null;
        }
        setWindowExiting(false);
      }
    ).then((fn) => {
      if (disposed) fn();
      else cleanup = fn;
    });
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  // Pause infinite CSS animations and live stats UI updates when hidden/minimized
  useEffect(() => {
    const syncVisibility = () => {
      document.documentElement.classList.toggle("app-hidden", document.hidden);
      setLiveStatsHidden(document.hidden);
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, []);

  // Subscribe to real sing-box Clash API traffic & unexpected core stops
  useEffect(() => {
    let unlistenStopped: (() => void) | undefined;
    ensureTrafficListener();

    let disposed = false;
    void onCoreStopped(() => {
      connectAttemptRef.current++;
      setConnState("disconnected");
      showToast("Соединение остановлено ядром sing-box");
    }).then((fn) => {
      if (disposed) fn();
      else unlistenStopped = fn;
    });

    return () => {
      disposed = true;
      disposeTrafficListener();
      unlistenStopped?.();
    };
  }, []);

  // Sync dynamic tray menu label & emerald status dot
  useEffect(() => {
    void updateTrayState(connectionState).catch(() => {});
  }, [connectionState]);

  // Listen for tray "Включить VPN" / "Выключить VPN" clicks
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let disposed = false;
    void onTrayToggleConnect(() => {
      toggleConnectRef.current();
    }).then((unlisten) => {
      if (disposed) unlisten();
      else dispose = unlisten;
    });
    return () => {
      disposed = true;
      dispose?.();
    };
  }, []);

  useEffect(() => {
    applyDocumentTheme(data.settings.theme);
    if (data.settings.theme === "system") {
      const mq = window.matchMedia("(prefers-color-scheme: light)");
      const handler = () => applyDocumentTheme("system");
      mq.addEventListener("change", handler);
      return () => mq.removeEventListener("change", handler);
    }
  }, [data.settings.theme]);

  useEffect(() => {
    syncLiveStatsConnection(connectionState);
  }, [connectionState]);

  // Show floating HUD pill notification on real VPN connect / disconnect transitions
  const prevHudConnRef = useRef<ConnectionState>("disconnected");
  useEffect(() => {
    const prev = prevHudConnRef.current;
    prevHudConnRef.current = connectionState;
    if (!loaded || !data.settings.hudEnabled) return;

    const resolvedTheme: "dark" | "light" = document.documentElement.classList.contains("light")
      ? "light"
      : "dark";

    const proxy = data.proxies.find((p) => p.id === data.activeProxyId);

    if (connectionState === "connecting" && prev !== "connecting") {
      void showHudNotification({
        connected: false,
        loading: true,
        title: "Подключение...",
        country: proxy?.country || proxy?.name || null,
        latencyMs: null,
        speedMbps: null,
        position: data.settings.hudPosition,
        preview: false,
        theme: resolvedTheme,
        animMs: data.settings.hudAnimMs,
        stayMs: data.settings.hudStayMs,
      }).catch(() => {});
    } else if (connectionState === "connected" && prev !== "connected") {
      void showHudNotification({
        connected: true,
        loading: false,
        title: "Подключён",
        country: proxy?.country || proxy?.name || null,
        latencyMs: proxy?.latencyMs ?? null,
        speedMbps: proxy?.speedMbps ?? null,
        position: data.settings.hudPosition,
        preview: false,
        theme: resolvedTheme,
        animMs: data.settings.hudAnimMs,
        stayMs: data.settings.hudStayMs,
      }).catch(() => {});
    } else if (
      connectionState === "disconnected" &&
      (prev === "connected" || prev === "connecting")
    ) {
      void showHudNotification({
        connected: false,
        loading: false,
        title: "Отключён",
        country: null,
        latencyMs: null,
        speedMbps: null,
        position: data.settings.hudPosition,
        preview: false,
        theme: resolvedTheme,
        animMs: data.settings.hudAnimMs,
        stayMs: data.settings.hudStayMs,
      }).catch(() => {});
    }
  }, [
    connectionState,
    loaded,
    data.settings.hudEnabled,
    data.settings.hudPosition,
    data.settings.hudAnimMs,
    data.settings.hudStayMs,
    data.proxies,
    data.activeProxyId,
  ]);

  const activeProxy = useMemo(
    () => data.proxies.find((p) => p.id === data.activeProxyId) ?? null,
    [data.proxies, data.activeProxyId]
  );

  // Hot-reload sing-box if proxy or network/routing settings change while connected
  const coreConfigSignature = useMemo(() => computeCoreConfigSignature(data), [data]);

  const prevSignatureRef = useRef(coreConfigSignature);
  useEffect(() => {
    // While connecting, the connect flow itself records which config it started with.
    if (connectionState === "connecting") return;
    if (!loaded || connectionState !== "connected") {
      prevSignatureRef.current = coreConfigSignature;
      return;
    }
    if (prevSignatureRef.current === coreConfigSignature) return;
    prevSignatureRef.current = coreConfigSignature;

    // The timer is intentionally NOT cleared when unrelated state changes re-run this
    // effect (e.g. switching tabs updates settings) — that used to drop pending reloads.
    // It always reads the latest data at fire time.
    if (reloadCoreTimerRef.current) window.clearTimeout(reloadCoreTimerRef.current);
    reloadCoreTimerRef.current = window.setTimeout(() => {
      reloadCoreTimerRef.current = null;
      const attempt = ++connectAttemptRef.current;
      void enqueueCoreOp(async () => {
        if (attempt !== connectAttemptRef.current) return;
        if (connectionStateRef.current !== "connected") return;
        const latest = latestDataRef.current;
        const proxy = latest.proxies.find((p) => p.id === latest.activeProxyId);
        if (!proxy) return;
        prevSignatureRef.current = computeCoreConfigSignature(latest);
        try {
          await startCore(proxy, latest.settings);
          if (attempt !== connectAttemptRef.current) {
            await stopCore().catch(() => {});
          }
        } catch (err) {
          if (attempt !== connectAttemptRef.current) return;
          setConnState("disconnected");
          handleCoreStartError(err);
        }
      });
    }, 350);
  }, [loaded, coreConfigSignature, connectionState, enqueueCoreOp, handleCoreStartError]);

  useEffect(
    () => () => {
      if (reloadCoreTimerRef.current) window.clearTimeout(reloadCoreTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (toastCloseTimerRef.current) window.clearTimeout(toastCloseTimerRef.current);
      if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
      if (windowRestoreTimerRef.current) window.clearTimeout(windowRestoreTimerRef.current);
      if (compactTimerRef.current) window.clearTimeout(compactTimerRef.current);
    },
    []
  );

  const updateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      mutateAndPersist((prev) => ({
        ...prev,
        settings: { ...prev.settings, ...patch },
      }));
    },
    [mutateAndPersist]
  );

  const activeTab = data.settings.lastTab;
  const sidebarExpanded = data.settings.sidebarExpanded;

  const setActiveTab = useCallback(
    (lastTab: TabId) => {
      updateSettings({ lastTab });
    },
    [updateSettings]
  );

  const handleWindowMinimize = () => {
    void minimizeWindow();
  };

  const handleWindowToggleMaximize = async () => {
    const nextMax = await toggleMaximizeWindow();
    setIsMaximized(nextMax);
    triggerShellSettle();
  };

  const handleWindowClose = () => {
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    if (windowRestoreTimerRef.current) window.clearTimeout(windowRestoreTimerRef.current);

    if (latestDataRef.current.settings.minimizeToTray) {
      setWindowExiting(true);
      void flushPersistence().catch(() => {});
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        void closeWindow(true)
          .catch(() => {})
          .finally(() => {
            windowRestoreTimerRef.current = window.setTimeout(() => {
              windowRestoreTimerRef.current = null;
              setWindowExiting(false);
            }, 60);
          });
      }, 155);
    } else {
      setWindowExiting(true);
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        void Promise.all([
          flushPersistence().catch(() => {}),
          enqueueCoreOp(() => stopCore().catch(() => {})),
        ]).finally(() => {
          void closeWindow(false);
        });
      }, 140);
    }
  };

  const handleToggleConnect = async () => {
    const attempt = ++connectAttemptRef.current;
    const isCancelled = () => attempt !== connectAttemptRef.current;

    if (connectionStateRef.current === "connected" || connectionStateRef.current === "connecting") {
      if (reloadCoreTimerRef.current) {
        window.clearTimeout(reloadCoreTimerRef.current);
        reloadCoreTimerRef.current = null;
      }
      setConnState("disconnected");
      resetTotalTraffic();
      await enqueueCoreOp(async () => {
        await stopCore().catch(() => {});
      });
      return;
    }

    const initialProxy =
      latestDataRef.current.proxies.find((p) => p.id === latestDataRef.current.activeProxyId) ??
      null;
    if (!initialProxy) {
      setActiveTab("proxies");
      showToast("Сначала добавьте или выберите прокси", "info");
      return;
    }

    setConnState("connecting");

    // A rejected IPC call must not leave the UI stuck in "connecting".
    const testRes = await testProxyConnection(initialProxy).catch(
      (err): ProxyTestResult => ({ ok: false, error: String(err) })
    );
    // User pressed "disconnect" or switched active proxy while test was running.
    if (isCancelled() || latestDataRef.current.activeProxyId !== initialProxy.id) {
      if (!isCancelled()) {
        setConnState("disconnected");
      }
      return;
    }
    if (!testRes.ok) {
      const errMsg = testRes.error ?? "Прокси не отвечает";
      mutateAndPersist((prev) => ({
        ...prev,
        proxies: prev.proxies.map((p) =>
          p.id === initialProxy.id ? { ...p, lastError: errMsg } : p
        ),
      }));
      setConnState("disconnected");
      showToast(`Не удалось подключиться к прокси: ${errMsg}`);
      return;
    }

    mutateAndPersist((prev) => ({
      ...prev,
      proxies: prev.proxies.map((p) =>
        p.id === initialProxy.id
          ? {
              ...p,
              latencyMs: testRes.latencyMs,
              speedMbps: testRes.speedMbps ?? p.speedMbps,
              exitIp: testRes.exitIp,
              country: testRes.country,
              countryCode: testRes.countryCode,
              udpSupported: testRes.udpSupported,
              lastError: null,
            }
          : p
      ),
    }));

    await enqueueCoreOp(async () => {
      if (isCancelled()) return;
      const latest = latestDataRef.current;
      const proxy = latest.proxies.find((p) => p.id === latest.activeProxyId);
      if (!proxy || proxy.id !== initialProxy.id) {
        if (!isCancelled()) {
          setConnState("disconnected");
        }
        return;
      }
      prevSignatureRef.current = computeCoreConfigSignature(latest);
      try {
        await startCore(proxy, latest.settings);
        if (isCancelled()) {
          await stopCore().catch(() => {});
          return;
        }
        resetTotalTraffic();
        setConnState("connected");
      } catch (err) {
        if (isCancelled()) return;
        setConnState("disconnected");
        handleCoreStartError(err);
      }
    });
  };

  toggleConnectRef.current = () => {
    void handleToggleConnect();
  };

  const handleSelectProxy = useCallback(
    (activeProxyId: string) => {
      const prevActiveId = latestDataRef.current.activeProxyId;
      if (
        prevActiveId !== activeProxyId &&
        connectionStateRef.current === "connecting"
      ) {
        connectAttemptRef.current++;
        setConnState("disconnected");
        void enqueueCoreOp(() => stopCore().catch(() => {}));
      }
      mutateAndPersist((prev) => ({ ...prev, activeProxyId }));
    },
    [enqueueCoreOp, mutateAndPersist]
  );

  const handleAddOrUpdateProxies = (items: ProxyItem[], isEdit: boolean) => {
    mutateAndPersist((prev) => {
      if (isEdit && items.length === 1) {
        const updated = items[0];
        return {
          ...prev,
          proxies: prev.proxies.map((p) => (p.id === updated.id ? updated : p)),
        };
      }
      const nextProxies = [...items, ...prev.proxies];
      return {
        ...prev,
        proxies: nextProxies,
        activeProxyId: prev.activeProxyId ?? items[0]?.id ?? null,
      };
    });
  };

  const handleDeleteProxy = (id: string) => {
    const remainingCount = latestDataRef.current.proxies.filter((p) => p.id !== id).length;
    const isDeletingActiveWhileConnecting =
      latestDataRef.current.activeProxyId === id && connectionStateRef.current === "connecting";
    if (
      (remainingCount === 0 && connectionStateRef.current !== "disconnected") ||
      isDeletingActiveWhileConnecting
    ) {
      connectAttemptRef.current++;
      if (reloadCoreTimerRef.current) {
        window.clearTimeout(reloadCoreTimerRef.current);
        reloadCoreTimerRef.current = null;
      }
      setConnState("disconnected");
      resetTotalTraffic();
      void enqueueCoreOp(() => stopCore().catch(() => {}));
    }
    mutateAndPersist((prev) => {
      const remaining = prev.proxies.filter((p) => p.id !== id);
      const nextActive =
        prev.activeProxyId === id ? remaining[0]?.id ?? null : prev.activeProxyId;
      return {
        ...prev,
        proxies: remaining,
        activeProxyId: nextActive,
      };
    });
  };

  const handleTestProxy = async (proxy: ProxyItem) => {
    if (testingIdsRef.current.has(proxy.id)) return;
    testingIdsRef.current.add(proxy.id);
    setTestingIds((prev) => ({ ...prev, [proxy.id]: true }));
    try {
      const res = await testProxyConnection(proxy).catch(
        (err): ProxyTestResult => ({ ok: false, error: String(err) })
      );
      mutateAndPersist((prev) => ({
        ...prev,
        proxies: prev.proxies.map((p) =>
          p.id === proxy.id
            ? {
                ...p,
                latencyMs: res.ok ? res.latencyMs : null,
                speedMbps: res.ok ? res.speedMbps : null,
                exitIp: res.ok ? res.exitIp : p.exitIp,
                country: res.ok ? res.country : p.country,
                countryCode: res.ok ? res.countryCode : p.countryCode,
                udpSupported: res.ok ? res.udpSupported : null,
                lastError: res.ok ? null : res.error ?? "Нет ответа",
              }
            : p
        ),
      }));
    } finally {
      testingIdsRef.current.delete(proxy.id);
      setTestingIds((prev) => {
        const copy = { ...prev };
        delete copy[proxy.id];
        return copy;
      });
    }
  };

  const handleTestAll = async () => {
    const queueIds = latestDataRef.current.proxies.map((p) => p.id);
    const concurrency = Math.min(4, queueIds.length);
    const workers = Array.from({ length: concurrency }, async () => {
      while (queueIds.length > 0) {
        const id = queueIds.shift();
        if (!id) continue;
        const fresh = latestDataRef.current.proxies.find((p) => p.id === id);
        if (fresh) {
          await handleTestProxy(fresh);
        }
      }
    });
    await Promise.all(workers);
  };

  const handleToggleCompactMode = () => {
    if (compactMorphing) return;
    const nextCompact = !compactMode;
    setCompactMorphing(true);

    // Fade out current content quickly (110ms), then smoothly animate the native
    // window bounds at 60 FPS, and fade the new layout in as the window lands.
    if (compactTimerRef.current) window.clearTimeout(compactTimerRef.current);
    compactTimerRef.current = window.setTimeout(() => {
      compactTimerRef.current = null;
      if (nextCompact) {
        // Switch to compact DOM before shrinking so the 12-col grid doesn't reflow
        // on every frame of the shrink animation.
        setCompactMode(true);
      }
      void setWindowCompactMode(nextCompact, savedWindowSizeRef.current).then((prev) => {
        if (nextCompact && prev) {
          savedWindowSizeRef.current = prev;
        }
        if (!nextCompact) {
          setCompactMode(false);
        }
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            setCompactMorphing(false);
          });
        });
      });
    }, 110);
  };

  if (!loaded) {
    return (
      <div
        className={`app-shell w-screen h-screen overflow-hidden ${
          isMaximized ? "rounded-none border-transparent" : "rounded-[26px]"
        }`}
      />
    );
  }

  return (
    <div
      className={`app-shell w-screen h-screen overflow-hidden flex transition-opacity duration-200 ${
        isMaximized && !compactMode ? "rounded-none border-transparent" : "rounded-[26px]"
      } ${isSettling ? "animate-shell-settle" : ""} ${
        windowExiting ? "opacity-0 scale-[0.96]" : "opacity-100 scale-100"
      }`}
    >
      {!compactMode && (
        <div
          className={`shrink-0 flex transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            compactMorphing ? "-translate-x-5 opacity-0" : "translate-x-0 opacity-100"
          }`}
        >
          <Sidebar
            activeTab={activeTab}
            onSelectTab={setActiveTab}
            expanded={sidebarExpanded}
            onToggleExpand={() => updateSettings({ sidebarExpanded: !sidebarExpanded })}
            connectionState={connectionState}
          />
        </div>
      )}

      <div
        className="relative z-10 flex-1 flex flex-col min-w-0 h-full"
        style={{ contain: "layout style" }}
      >
        <TitleBar
          title={TAB_META[activeTab].title}
          subtitle={TAB_META[activeTab].subtitle}
          minimizeToTray={data.settings.minimizeToTray}
          isMaximized={isMaximized}
          compactMode={compactMode}
          onToggleCompact={handleToggleCompactMode}
          onMinimize={handleWindowMinimize}
          onToggleMaximize={() => void handleWindowToggleMaximize()}
          onClose={handleWindowClose}
        />

        <main
          key={`${compactMode ? "compact" : activeTab}`}
          className={`flex-1 min-h-0 overflow-hidden transition-[transform,opacity] duration-180 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            compactMorphing
              ? "opacity-0 scale-[0.97] translate-y-1"
              : "opacity-100 scale-100 translate-y-0 animate-tab-enter"
          }`}
        >
          {(compactMode || activeTab === "dashboard") && (
            <Dashboard
              proxies={data.proxies}
              activeProxy={activeProxy}
              connectionState={connectionState}
              settings={data.settings}
              compactMode={compactMode}
              onToggleConnect={() => void handleToggleConnect()}
              onSelectProxy={handleSelectProxy}
              onGoToProxies={() => {
                if (compactMode) handleToggleCompactMode();
                setActiveTab("proxies");
              }}
              onGoToSettings={() => {
                if (compactMode) handleToggleCompactMode();
                setActiveTab("rules");
              }}
              onChangeCaptureMode={(captureMode) => updateSettings({ captureMode })}
              onChangeRoutingMode={(routingMode) => updateSettings({ routingMode })}
            />
          )}

          {!compactMode && activeTab === "proxies" && (
            <Proxies
              proxies={data.proxies}
              activeProxyId={data.activeProxyId}
              testingIds={testingIds}
              onSelectProxy={handleSelectProxy}
              onAddOrUpdateProxies={handleAddOrUpdateProxies}
              onDeleteProxy={handleDeleteProxy}
              onTestProxy={(p) => void handleTestProxy(p)}
              onTestAll={() => void handleTestAll()}
            />
          )}

          {!compactMode && activeTab === "rules" && (
            <Rules
              settings={data.settings}
              onUpdateSettings={updateSettings}
              onShowToast={(msg, type) => showToast(msg, type)}
            />
          )}

          {!compactMode && activeTab === "requests" && (
            <Requests
              connectionState={connectionState}
              settings={data.settings}
              onUpdateSettings={(updater) =>
                mutateAndPersist((prev) => ({
                  ...prev,
                  settings: updater(prev.settings),
                }))
              }
              onShowToast={(msg, type) => showToast(msg, type)}
            />
          )}

          {!compactMode && activeTab === "settings" && (
            <Settings
              settings={data.settings}
              onUpdateSettings={updateSettings}
              onShowToast={(msg, type) => showToast(msg, type)}
              updateProgress={updateProgress}
              onApplyPendingUpdate={() => {
                void applyPendingUpdate().catch((err) => {
                  showToast(`Не удалось перезапустить для обновления: ${String(err)}`);
                });
              }}
              onDismissUpdate={() => setUpdateProgress(null)}
            />
          )}
        </main>

        {/* Update progress bar card (visible on non-Settings tabs too) */}
        {updateProgress && activeTab !== "settings" && (
          <div className="fixed bottom-5 right-5 z-40 w-[320px] glass-sheet rounded-[28px] p-4 space-y-2.5 animate-chip-pop">
            <div className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="font-semibold text-[var(--text-primary)] truncate">
                {updateProgress.version
                  ? `Обновление v${updateProgress.version}`
                  : "Обновление Sweek"}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className={`font-num font-bold ${
                    updateProgress.stage === "error"
                      ? "text-[var(--danger)]"
                      : updateProgress.percent >= 100
                        ? "text-[var(--success)]"
                        : "text-[var(--accent)]"
                  }`}
                >
                  {updateProgress.percent}%
                </span>
                {updateProgress.stage === "error" && (
                  <button
                    type="button"
                    onClick={() => setUpdateProgress(null)}
                    aria-label="Закрыть"
                    title="Закрыть"
                    className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-90 transition-[background-color,color,transform] cursor-pointer"
                  >
                    <CloseIcon className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div
              style={{ backgroundColor: "var(--bg-control)" }}
              className="h-2 w-full rounded-full overflow-hidden"
            >
              <div
                className={`h-full w-full origin-left rounded-full transition-transform duration-200 ${
                  updateProgress.stage === "error"
                    ? "bg-[var(--danger)]"
                    : updateProgress.percent >= 100
                      ? "bg-[var(--success)]"
                      : "bg-[var(--accent)]"
                }`}
                style={{
                  transform: `scaleX(${Math.max(0.04, Math.min(1, updateProgress.percent / 100))})`,
                }}
              />
            </div>

            <div className="text-[11.5px] text-[var(--text-secondary)] leading-snug">
              {updateProgress.message}
            </div>

            {updateProgress.stage === "ready" && (
              <button
                type="button"
                onClick={() => {
                  void applyPendingUpdate().catch((err) => {
                    showToast(`Не удалось перезапустить для обновления: ${String(err)}`);
                  });
                }}
                style={{
                  backgroundColor: "var(--success-soft)",
                  color: "var(--success)",
                  borderTop: "2px solid var(--success-border)",
                }}
                className="btn-tactile w-full h-[38px] rounded-full text-[13px] font-semibold cursor-pointer"
              >
                Перезагрузить приложение
              </button>
            )}
          </div>
        )}

        {/* Port conflict instruction modal */}
        <AnimatedModal
          open={portConflict !== null}
          onClose={() => setPortConflict(null)}
          maxWidthClass="max-w-[440px]"
        >
          {(requestClose) =>
            portConflict && (
              <div className="p-6 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="font-display text-[15.5px] font-semibold text-[var(--text-primary)]">
                      Порт {portConflict.port} уже занят
                    </h3>
                    <p className="text-[13px] text-[var(--text-secondary)] mt-1 leading-snug">
                      Другая программа (например, v2rayN, Nekoray или другой прокси-клиент) уже
                      использует локальный порт{" "}
                      <span className="font-num font-bold text-[var(--text-primary)]">
                        {portConflict.port}
                      </span>
                      .
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={requestClose}
                    className="pill-control w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                  >
                    <CloseIcon className="w-4 h-4" />
                  </button>
                </div>

                <div
                  style={{
                    backgroundColor: "var(--bg-control)",
                    borderTop: "2px solid var(--border-top)",
                  }}
                  className="rounded-[24px] p-4 space-y-2 text-[13px] text-[var(--text-secondary)] leading-relaxed"
                >
                  <div className="font-semibold text-[var(--text-primary)]">
                    Как исправить за 10 секунд:
                  </div>
                  <ol className="list-decimal list-inside space-y-1">
                    <li>
                      Откройте раздел{" "}
                      <span className="font-semibold text-[var(--text-primary)]">Настройки</span>{" "}
                      (кнопка ниже).
                    </li>
                    <li>
                      В блоке{" "}
                      <span className="font-semibold text-[var(--text-primary)]">
                        Сеть → Локальный порт
                      </span>{" "}
                      замените{" "}
                      <span className="font-num font-bold text-[var(--danger)]">
                        {portConflict.port}
                      </span>{" "}
                      на{" "}
                      <span className="font-num font-bold text-[var(--success)]">
                        {portConflict.suggested}
                      </span>{" "}
                      (или любой свободный от 1024 до 65535).
                    </li>
                    <li>Вернитесь на главную и нажмите «Подключить».</li>
                  </ol>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={requestClose}
                    className="pill-control h-[42px] px-4 text-[13.5px] font-semibold cursor-pointer"
                  >
                    Закрыть
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      requestClose();
                      if (compactMode) handleToggleCompactMode();
                      setActiveTab("settings");
                    }}
                    className="pill-primary h-[42px] px-4 text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <SettingsIcon className="w-4 h-4" />
                    Настройки
                  </button>
                </div>
              </div>
            )
          }
        </AnimatedModal>

        {/* Animated Shlak Pill Toast */}
        {toast && (
          <div
            className={`fixed bottom-5 right-5 z-50 w-fit max-w-[calc(100vw-2.5rem)] sm:max-w-[600px] rounded-[24px] pl-5 pr-3 py-2.5 flex items-center gap-3 shadow-[0_12px_32px_rgba(0,0,0,0.45)] text-[13.5px] font-medium leading-snug ${TOAST_STYLES[toast.type]} ${
              toast.closing ? "animate-chip-out" : "animate-chip-pop"
            }`}
          >
            <span className="selectable-text min-w-0 whitespace-normal break-words">
              {toast.text}
            </span>
            <button
              type="button"
              onClick={dismissToast}
              aria-label="Закрыть уведомление"
              title="Закрыть"
              className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-white/10 active:scale-90 transition-[background-color,transform] cursor-pointer shrink-0"
            >
              <CloseIcon className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
