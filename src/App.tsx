import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppData,
  AppSettings,
  ConnectionState,
  DEFAULT_SETTINGS,
  ProxyItem,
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

  const handleCoreStartError = (err: unknown) => {
    const msg = String(err);
    if (msg === "NEEDS_ELEVATION") {
      void relaunchAsAdmin(true).catch((e) => showToast(String(e)));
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
  };

  const [testingIds, setTestingIds] = useState<Record<string, boolean>>({});
  const [compactMode, setCompactMode] = useState(false);
  const [compactMorphing, setCompactMorphing] = useState(false);
  const savedWindowSizeRef = useRef<{ width: number; height: number } | undefined>(undefined);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const updateVersionRef = useRef<string | undefined>(undefined);
  const reloadCoreTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const toggleConnectRef = useRef<() => void>(() => {});
  const latestDataRef = useRef<AppData>(data);
  const connectionStateRef = useRef<ConnectionState>("disconnected");
  connectionStateRef.current = connectionState;
  /** Incremented on every connect/disconnect click; stale async connect steps bail out. */
  const connectAttemptRef = useRef(0);

  /** Updates React state AND schedules debounced atomic write to disk. */
  const mutateAndPersist = useCallback((updater: (prev: AppData) => AppData) => {
    setData((prev) => {
      const next = updater(prev);
      latestDataRef.current = next;
      try {
        localStorage.setItem(THEME_CACHE_KEY, next.settings.theme);
      } catch {
        // ignore
      }
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void saveAppData(latestDataRef.current);
      }, 300);
      return next;
    });
  }, []);

  const showToast = (text: string, type: ToastType = "error") => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    if (toastCloseTimerRef.current) {
      window.clearTimeout(toastCloseTimerRef.current);
      toastCloseTimerRef.current = null;
    }
    setToast({ text, type, closing: false });
    toastTimerRef.current = window.setTimeout(() => {
      dismissToast();
    }, 5200);
  };

  const dismissToast = () => {
    if (toastCloseTimerRef.current) window.clearTimeout(toastCloseTimerRef.current);
    setToast((prev) => (prev ? { ...prev, closing: true } : null));
    toastCloseTimerRef.current = window.setTimeout(() => {
      toastCloseTimerRef.current = null;
      setToast(null);
    }, 160);
  };

  const triggerShellSettle = () => {
    setIsSettling(true);
    if (settleTimerRef.current) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      setIsSettling(false);
    }, 230);
  };

  // Load persisted state from disk and sync live core status on startup
  useEffect(() => {
    void Promise.all([loadAppData(), getCoreStatus(), takeAutoConnect()]).then(
      ([loadedData, startedAtMs, autoConnect]) => {
        const validTab: TabId =
          loadedData.settings?.lastTab === "proxies" ||
          loadedData.settings?.lastTab === "rules" ||
          loadedData.settings?.lastTab === "requests" ||
          loadedData.settings?.lastTab === "settings"
            ? loadedData.settings.lastTab
            : "dashboard";

        const hydrated: AppData = {
          proxies: loadedData.proxies ?? [],
          activeProxyId: loadedData.activeProxyId ?? null,
          settings: {
            ...DEFAULT_SETTINGS,
            ...(loadedData.settings ?? {}),
            lastTab: validTab,
          },
        };
        latestDataRef.current = hydrated;
        applyDocumentTheme(hydrated.settings.theme);
        try {
          localStorage.setItem(THEME_CACHE_KEY, hydrated.settings.theme);
        } catch {
          // ignore
        }
        if (startedAtMs != null) {
          syncLiveStatsConnection("connected", startedAtMs);
          setConnectionState("connected");
        }
        setData(hydrated);
        setLoaded(true);

        if (autoConnect && startedAtMs == null && hydrated.activeProxyId) {
          window.setTimeout(() => {
            toggleConnectRef.current();
          }, 120);
        }
      }
    );
  }, []);

  // Automatic GitHub Releases update check on launch (if online)
  useEffect(() => {
    if (!loaded) return;
    let unlistenUpdate: (() => void) | undefined;
    let cancelled = false;

    void onUpdateProgress((progress) => {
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
        if (info?.hasUpdate && info.downloadUrl && info.assetName) {
          updateVersionRef.current = info.latestVersion;
          setUpdateProgress({
            stage: "downloading",
            percent: 0,
            message: `Найдено обновление v${info.latestVersion} — подготовка загрузки...`,
            version: info.latestVersion,
          });
          void installUpdate(info.downloadUrl, info.assetName).catch((err) => {
            setUpdateProgress({
              stage: "error",
              percent: 0,
              message: `Ошибка автообновления: ${String(err)}`,
              version: info.latestVersion,
            });
            showToast(`Ошибка автообновления: ${String(err)}`);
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
        void saveAppData(latestDataRef.current);
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [loaded]);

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
      setConnectionState("disconnected");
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
    void updateTrayState(connectionState);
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

    if (connectionState === "connected" && prev !== "connected") {
      const proxy = data.proxies.find((p) => p.id === data.activeProxyId);
      void showHudNotification({
        connected: true,
        title: "Подключён",
        country: proxy?.country || proxy?.name || null,
        latencyMs: proxy?.latencyMs ?? null,
        speedMbps: proxy?.speedMbps ?? null,
        position: data.settings.hudPosition,
        preview: false,
        theme: resolvedTheme,
        animMs: data.settings.hudAnimMs,
        stayMs: data.settings.hudStayMs,
      });
    } else if (connectionState === "disconnected" && prev === "connected") {
      void showHudNotification({
        connected: false,
        title: "Отключён",
        country: null,
        latencyMs: null,
        speedMbps: null,
        position: data.settings.hudPosition,
        preview: false,
        theme: resolvedTheme,
        animMs: data.settings.hudAnimMs,
        stayMs: data.settings.hudStayMs,
      });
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
      if (connectionStateRef.current !== "connected") return;
      const latest = latestDataRef.current;
      const proxy = latest.proxies.find((p) => p.id === latest.activeProxyId);
      if (!proxy) return;
      const attempt = connectAttemptRef.current;
      prevSignatureRef.current = computeCoreConfigSignature(latest);
      void startCore(proxy, latest.settings).catch((err) => {
        if (attempt !== connectAttemptRef.current) return;
        setConnectionState("disconnected");
        handleCoreStartError(err);
      });
    }, 350);
  }, [loaded, coreConfigSignature, connectionState]);

  useEffect(
    () => () => {
      if (reloadCoreTimerRef.current) window.clearTimeout(reloadCoreTimerRef.current);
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
    void saveAppData(latestDataRef.current);
    if (data.settings.minimizeToTray) {
      setWindowExiting(true);
      window.setTimeout(() => {
        void closeWindow(true).then(() => {
          window.setTimeout(() => setWindowExiting(false), 60);
        });
      }, 155);
    } else {
      setWindowExiting(true);
      window.setTimeout(() => {
        void stopCore().finally(() => {
          void closeWindow(false);
        });
      }, 140);
    }
  };

  const handleToggleConnect = async () => {
    const attempt = ++connectAttemptRef.current;
    const isCancelled = () => attempt !== connectAttemptRef.current;

    if (connectionState === "connected" || connectionState === "connecting") {
      if (reloadCoreTimerRef.current) {
        window.clearTimeout(reloadCoreTimerRef.current);
        reloadCoreTimerRef.current = null;
      }
      setConnectionState("disconnected");
      resetTotalTraffic();
      await stopCore();
      return;
    }

    if (!activeProxy) {
      setActiveTab("proxies");
      showToast("Сначала добавьте или выберите SOCKS5-прокси", "info");
      return;
    }

    setConnectionState("connecting");

    const testRes = await testProxyConnection(activeProxy);
    // User pressed "disconnect" (or the proxy changed) while the test was running.
    if (isCancelled()) return;
    if (!testRes.ok) {
      const errMsg = testRes.error ?? "Прокси не отвечает";
      mutateAndPersist((prev) => ({
        ...prev,
        proxies: prev.proxies.map((p) =>
          p.id === activeProxy.id ? { ...p, lastError: errMsg } : p
        ),
      }));
      setConnectionState("disconnected");
      showToast(`Не удалось подключиться к прокси: ${errMsg}`);
      return;
    }

    mutateAndPersist((prev) => ({
      ...prev,
      proxies: prev.proxies.map((p) =>
        p.id === activeProxy.id
          ? {
              ...p,
              latencyMs: testRes.latencyMs,
              speedMbps: testRes.speedMbps ?? p.speedMbps,
              exitIp: testRes.exitIp,
              country: testRes.country,
              countryCode: testRes.countryCode,
              lastError: null,
            }
          : p
      ),
    }));

    try {
      const latest = latestDataRef.current;
      const proxy = latest.proxies.find((p) => p.id === latest.activeProxyId) ?? activeProxy;
      prevSignatureRef.current = computeCoreConfigSignature(latest);
      await startCore(proxy, latest.settings);
      if (isCancelled()) {
        // Disconnect was requested while sing-box was starting: make sure it is not left running.
        if (connectionStateRef.current === "disconnected") await stopCore();
        return;
      }
      resetTotalTraffic();
      setConnectionState("connected");
    } catch (err) {
      if (isCancelled()) return;
      setConnectionState("disconnected");
      handleCoreStartError(err);
    }
  };

  toggleConnectRef.current = () => {
    void handleToggleConnect();
  };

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
    if (remainingCount === 0 && connectionStateRef.current !== "disconnected") {
      // The last proxy is gone: nothing to route through, so stop the core instead of
      // leaving it running with a deleted upstream.
      connectAttemptRef.current++;
      if (reloadCoreTimerRef.current) {
        window.clearTimeout(reloadCoreTimerRef.current);
        reloadCoreTimerRef.current = null;
      }
      setConnectionState("disconnected");
      resetTotalTraffic();
      void stopCore();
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
    setTestingIds((prev) => ({ ...prev, [proxy.id]: true }));
    try {
      const res = await testProxyConnection(proxy);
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
                lastError: res.ok ? null : res.error ?? "Нет ответа",
              }
            : p
        ),
      }));
    } finally {
      setTestingIds((prev) => ({ ...prev, [proxy.id]: false }));
    }
  };

  const handleTestAll = async () => {
    const queue = [...data.proxies];
    const concurrency = Math.min(4, queue.length);
    const workers = Array.from({ length: concurrency }, async () => {
      while (queue.length > 0) {
        const next = queue.shift();
        if (next) {
          await handleTestProxy(next);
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
    window.setTimeout(() => {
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
          className={`shrink-0 flex transition-all duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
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
          className={`flex-1 min-h-0 overflow-hidden will-change-[transform,opacity] transition-[transform,opacity] duration-180 ease-[cubic-bezier(0.22,1,0.36,1)] ${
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
              onSelectProxy={(activeProxyId) =>
                mutateAndPersist((prev) => ({ ...prev, activeProxyId }))
              }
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
              onSelectProxy={(activeProxyId) =>
                mutateAndPersist((prev) => ({ ...prev, activeProxyId }))
              }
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
              <span
                className={`font-num font-bold shrink-0 ${
                  updateProgress.stage === "error"
                    ? "text-[var(--danger)]"
                    : updateProgress.percent >= 100
                      ? "text-[var(--success)]"
                      : "text-[var(--accent)]"
                }`}
              >
                {updateProgress.percent}%
              </span>
            </div>

            <div
              style={{ backgroundColor: "var(--bg-control)" }}
              className="h-2 w-full rounded-full overflow-hidden"
            >
              <div
                className={`h-full rounded-full transition-all duration-200 ${
                  updateProgress.stage === "error"
                    ? "bg-[var(--danger)]"
                    : updateProgress.percent >= 100
                      ? "bg-[var(--success)]"
                      : "bg-[var(--accent)]"
                }`}
                style={{ width: `${Math.max(4, Math.min(100, updateProgress.percent))}%` }}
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
            className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-[540px] rounded-full pl-5 pr-3 py-2.5 flex items-center gap-3 shadow-[0_12px_32px_rgba(0,0,0,0.45)] text-[13.5px] font-medium leading-snug ${TOAST_STYLES[toast.type]} ${
              toast.closing ? "animate-chip-out" : "animate-chip-pop"
            }`}
          >
            <span className="selectable-text">{toast.text}</span>
            <button
              type="button"
              onClick={dismissToast}
              aria-label="Закрыть уведомление"
              title="Закрыть"
              className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-white/10 active:scale-90 transition-all cursor-pointer shrink-0"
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
