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
import { CloseIcon } from "./components/Icons";
import { TitleBar } from "./components/TitleBar";
import { Sidebar } from "./components/Sidebar";
import { Dashboard } from "./pages/Dashboard";
import { Proxies } from "./pages/Proxies";
import { Requests } from "./pages/Requests";
import { Settings } from "./pages/Settings";
import {
  applyPendingUpdate,
  checkForUpdate,
  closeWindow,
  installUpdate,
  loadAppData,
  minimizeWindow,
  onCoreStopped,
  onCoreTraffic,
  onTrayToggleConnect,
  onUpdateProgress,
  saveAppData,
  startCore,
  stopCore,
  subscribeWindowState,
  testProxyConnection,
  toggleMaximizeWindow,
  updateTrayState,
} from "./utils/tauri";

const INITIAL_HISTORY = Array(24).fill(0);
const THEME_CACHE_KEY = "sweek_theme_cache";

const TAB_META: Record<TabId, { title: string; subtitle: string }> = {
  dashboard: { title: "Главная", subtitle: "Панель управления Sweek" },
  proxies: { title: "Прокси", subtitle: "SOCKS5 серверы" },
  requests: { title: "Запросы", subtitle: "Активные соединения через прокси" },
  settings: { title: "Настройки", subtitle: "Правила, сеть и система" },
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
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [downHistory, setDownHistory] = useState<number[]>(INITIAL_HISTORY);
  const [upHistory, setUpHistory] = useState<number[]>(INITIAL_HISTORY);
  const [totalDown, setTotalDown] = useState(0);
  const [totalUp, setTotalUp] = useState(0);

  const [toast, setToast] = useState<{ text: string; closing: boolean } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [testingIds, setTestingIds] = useState<Record<string, boolean>>({});
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(null);
  const updateVersionRef = useRef<string | undefined>(undefined);
  const reloadCoreTimerRef = useRef<number | null>(null);
  const toggleConnectRef = useRef<() => void>(() => {});
  const latestDataRef = useRef<AppData>(data);

  /** Updates React state AND immediately commits to disk (atomic write in Rust). */
  const mutateAndPersist = useCallback((updater: (prev: AppData) => AppData) => {
    setData((prev) => {
      const next = updater(prev);
      latestDataRef.current = next;
      try {
        localStorage.setItem(THEME_CACHE_KEY, next.settings.theme);
      } catch {
        // ignore
      }
      void saveAppData(next);
      return next;
    });
  }, []);

  const showToast = (text: string) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToast({ text, closing: false });
    toastTimerRef.current = window.setTimeout(() => {
      dismissToast();
    }, 5200);
  };

  const dismissToast = () => {
    setToast((prev) => (prev ? { ...prev, closing: true } : null));
    window.setTimeout(() => {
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

  // Load persisted state from disk on startup
  useEffect(() => {
    void loadAppData().then((loadedData) => {
      const validTab: TabId =
        loadedData.settings?.lastTab === "proxies" ||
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
      setData(hydrated);
      setLoaded(true);
    });
  }, []);

  // Automatic GitHub Releases update check on launch (if online)
  useEffect(() => {
    if (!loaded) return;
    let unlistenUpdate: (() => void) | undefined;

    void onUpdateProgress((progress) => {
      setUpdateProgress({
        ...progress,
        version: updateVersionRef.current,
      });
    }).then((fn) => {
      unlistenUpdate = fn;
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
      cleanup = fn;
    });
    return () => cleanup?.();
  }, []);

  // Subscribe to real sing-box Clash API traffic & unexpected core stops
  useEffect(() => {
    let unlistenTraffic: (() => void) | undefined;
    let unlistenStopped: (() => void) | undefined;

    void onCoreTraffic((sample) => {
      setDownHistory((prev) => [...prev.slice(1), sample.down]);
      setUpHistory((prev) => [...prev.slice(1), sample.up]);
      setTotalDown((t) => t + sample.down);
      setTotalUp((t) => t + sample.up);
    }).then((fn) => {
      unlistenTraffic = fn;
    });

    void onCoreStopped(() => {
      setConnectionState("disconnected");
      showToast("Соединение остановлено ядром sing-box");
    }).then((fn) => {
      unlistenStopped = fn;
    });

    return () => {
      unlistenTraffic?.();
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
    void onTrayToggleConnect(() => {
      toggleConnectRef.current();
    }).then((unlisten) => {
      dispose = unlisten;
    });
    return () => {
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
    if (connectionState !== "connected") {
      setSessionSeconds(0);
      setDownHistory(INITIAL_HISTORY);
      setUpHistory(INITIAL_HISTORY);
      return;
    }
    const interval = window.setInterval(() => {
      setSessionSeconds((s) => s + 1);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [connectionState]);

  const activeProxy = useMemo(
    () => data.proxies.find((p) => p.id === data.activeProxyId) ?? null,
    [data.proxies, data.activeProxyId]
  );

  // Hot-reload sing-box if proxy or network/routing settings change while connected
  const coreConfigSignature = useMemo(() => {
    if (!activeProxy) return "";
    const s = data.settings;
    return JSON.stringify({
      proxyId: activeProxy.id,
      host: activeProxy.host,
      port: activeProxy.port,
      user: activeProxy.username,
      pass: activeProxy.password,
      capture: s.captureMode,
      routing: s.routingMode,
      portLocal: s.localPort,
      dns: s.dnsServer,
      lan: s.lanBypass,
      wl: s.whitelist,
      bl: s.blacklist,
    });
  }, [activeProxy, data.settings]);

  const prevSignatureRef = useRef(coreConfigSignature);
  useEffect(() => {
    if (prevSignatureRef.current === coreConfigSignature) return;
    prevSignatureRef.current = coreConfigSignature;

    if (connectionState !== "connected" || !activeProxy) return;

    if (reloadCoreTimerRef.current) window.clearTimeout(reloadCoreTimerRef.current);
    reloadCoreTimerRef.current = window.setTimeout(() => {
      void startCore(activeProxy, data.settings).catch((err) => {
        setConnectionState("disconnected");
        showToast(String(err));
      });
    }, 350);
  }, [coreConfigSignature, connectionState, activeProxy, data.settings]);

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
    if (connectionState === "connected" || connectionState === "connecting") {
      setConnectionState("disconnected");
      setTotalDown(0);
      setTotalUp(0);
      await stopCore();
      return;
    }

    if (!activeProxy) {
      setActiveTab("proxies");
      showToast("Сначала добавьте или выберите SOCKS5-прокси");
      return;
    }

    setConnectionState("connecting");

    const testRes = await testProxyConnection(activeProxy);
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
      prevSignatureRef.current = coreConfigSignature;
      await startCore(activeProxy, latestDataRef.current.settings);
      setTotalDown(0);
      setTotalUp(0);
      setConnectionState("connected");
    } catch (err) {
      setConnectionState("disconnected");
      showToast(String(err));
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
    await Promise.all(data.proxies.map((p) => handleTestProxy(p)));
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
      className={`app-shell w-screen h-screen overflow-hidden flex ${
        isMaximized ? "rounded-none border-transparent" : "rounded-[26px]"
      } ${isSettling ? "animate-shell-settle" : ""} ${
        windowExiting ? "opacity-0 scale-[0.96]" : "opacity-100 scale-100"
      }`}
    >
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        expanded={sidebarExpanded}
        onToggleExpand={() => updateSettings({ sidebarExpanded: !sidebarExpanded })}
        connectionState={connectionState}
      />

      <div
        className="relative z-10 flex-1 flex flex-col min-w-0 h-full"
        style={{ contain: "layout style" }}
      >
        <TitleBar
          title={TAB_META[activeTab].title}
          subtitle={TAB_META[activeTab].subtitle}
          minimizeToTray={data.settings.minimizeToTray}
          isMaximized={isMaximized}
          onMinimize={handleWindowMinimize}
          onToggleMaximize={() => void handleWindowToggleMaximize()}
          onClose={handleWindowClose}
        />

        <main key={activeTab} className="flex-1 min-h-0 overflow-hidden animate-tab-enter">
          {activeTab === "dashboard" && (
            <Dashboard
              proxies={data.proxies}
              activeProxy={activeProxy}
              connectionState={connectionState}
              sessionSeconds={sessionSeconds}
              downHistory={downHistory}
              upHistory={upHistory}
              totalDown={totalDown}
              totalUp={totalUp}
              settings={data.settings}
              onToggleConnect={() => void handleToggleConnect()}
              onSelectProxy={(activeProxyId) =>
                mutateAndPersist((prev) => ({ ...prev, activeProxyId }))
              }
              onGoToProxies={() => setActiveTab("proxies")}
              onGoToSettings={() => setActiveTab("settings")}
              onChangeCaptureMode={(captureMode) => updateSettings({ captureMode })}
              onChangeRoutingMode={(routingMode) => updateSettings({ routingMode })}
            />
          )}

          {activeTab === "proxies" && (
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

          {activeTab === "requests" && (
            <Requests
              connectionState={connectionState}
              settings={data.settings}
              onUpdateSettings={(updater) =>
                mutateAndPersist((prev) => ({
                  ...prev,
                  settings: updater(prev.settings),
                }))
              }
              onShowToast={(msg) => showToast(msg)}
            />
          )}

          {activeTab === "settings" && (
            <Settings
              settings={data.settings}
              onUpdateSettings={updateSettings}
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
          <div className="fixed bottom-5 right-5 z-40 w-[320px] glass-sheet rounded-2xl p-3.5 shadow-2xl border border-[var(--border-accent)] space-y-2 animate-chip-pop">
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="font-semibold text-[var(--text-primary)] truncate">
                {updateProgress.version
                  ? `Обновление v${updateProgress.version}`
                  : "Обновление Sweek"}
              </span>
              <span
                className={`font-mono font-semibold shrink-0 ${
                  updateProgress.stage === "error"
                    ? "text-rose-400"
                    : updateProgress.percent >= 100
                      ? "text-emerald-400"
                      : "text-violet-400"
                }`}
              >
                {updateProgress.percent}%
              </span>
            </div>

            <div className="h-1.5 w-full rounded-full bg-black/25 dark:bg-white/[0.08] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-200 ${
                  updateProgress.stage === "error"
                    ? "bg-rose-500"
                    : updateProgress.percent >= 100
                      ? "bg-emerald-500"
                      : "bg-gradient-to-r from-violet-500 to-sky-400"
                }`}
                style={{ width: `${Math.max(4, Math.min(100, updateProgress.percent))}%` }}
              />
            </div>

            <div className="text-[11px] text-[var(--text-secondary)] leading-snug">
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
                className="btn-tactile w-full py-2 px-3 rounded-xl text-[12px] font-semibold bg-emerald-500 hover:bg-emerald-600 text-white shadow-lg shadow-emerald-500/20 cursor-pointer"
              >
                Перезагрузить приложение
              </button>
            )}
          </div>
        )}

        {/* Animated error / status Toast */}
        {toast && (
          <div
            className={`fixed bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-[540px] glass-sheet rounded-2xl pl-4 pr-2.5 py-2.5 flex items-center gap-2.5 shadow-2xl border border-red-500/35 text-[12.5px] leading-snug text-red-200 ${
              toast.closing ? "animate-chip-out" : "animate-chip-pop"
            }`}
          >
            <span>{toast.text}</span>
            <button
              type="button"
              onClick={dismissToast}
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
