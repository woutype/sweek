import { useEffect, useRef, useState } from "react";
import { AnimatedModal } from "../components/AnimatedModal";
import {
  BanIcon,
  ChevronRightIcon,
  CloseIcon,
  LogsIcon,
  RadarIcon,
  RouteIcon,
  ShieldIcon,
  SpinnerIcon,
} from "../components/Icons";
import { GlassDropdown } from "../components/GlassDropdown";
import { AppSettings, DnsServer, HudPosition, ThemeMode, UpdateProgress } from "../types";
import { RuleListDrawer } from "../components/RuleListDrawer";
import {
  checkCurrentIp,
  createDesktopShortcut,
  fetchLogs,
  hideHudPreview,
  setGlobalHotkey,
  showHudNotification,
} from "../utils/tauri";

interface SettingsProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onShowToast: (msg: string, type?: "success" | "error" | "info") => void;
  updateProgress: UpdateProgress | null;
  onApplyPendingUpdate: () => void;
}

const DNS_OPTIONS: { value: DnsServer; label: string }[] = [
  { value: "cloudflare", label: "Cloudflare (1.1.1.1)" },
  { value: "google", label: "Google (8.8.8.8)" },
  { value: "system", label: "Системный" },
];

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "dark", label: "Тёмная" },
  { value: "light", label: "Светлая" },
  { value: "system", label: "Системная" },
];

const HUD_POSITIONS: {
  id: HudPosition;
  arrow: string;
  label: string;
  slideHint: string;
}[] = [
  { id: "top-left", arrow: "↖", label: "Слева", slideHint: "Вылет слева" },
  { id: "top-center", arrow: "↑", label: "Центр", slideHint: "Вылет сверху" },
  { id: "top-right", arrow: "↗", label: "Справа", slideHint: "Вылет справа" },
  { id: "bottom-left", arrow: "↙", label: "Слева", slideHint: "Вылет слева" },
  { id: "bottom-center", arrow: "↓", label: "Центр", slideHint: "Вылет снизу" },
  { id: "bottom-right", arrow: "↘", label: "Справа", slideHint: "Вылет справа" },
];

function formatHotkeyLabel(hk: string | null): string {
  if (!hk) return "Не назначена";
  return hk
    .replace(/CommandOrControl/g, "Ctrl")
    .replace(/Control/g, "Ctrl")
    .replace(/Super/g, "Win");
}

function keyEventToShortcut(e: KeyboardEvent): string | null {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Control");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Super");

  const ignoreKeys = new Set(["Control", "Shift", "Alt", "Meta", "Dead", "Process", "Unidentified"]);
  if (ignoreKeys.has(e.key)) return null;
  if (mods.length === 0) return null; // Require at least one modifier for a global hotkey

  let key = "";
  if (/^Key[A-Z]$/.test(e.code)) {
    key = e.code.slice(3);
  } else if (/^Digit[0-9]$/.test(e.code)) {
    key = e.code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(e.code)) {
    key = e.code;
  } else if (e.code === "Space") {
    key = "Space";
  } else if (e.key.length === 1 && /[a-zA-Z0-9]/.test(e.key)) {
    key = e.key.toUpperCase();
  } else {
    return null;
  }

  return [...mods, key].join("+");
}

function ToggleSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      style={
        checked
          ? {
              backgroundColor: "var(--accent)",
              borderTop: "2px solid rgba(255,255,255,0.22)",
              boxShadow: "0 4px 14px rgba(139, 92, 246, 0.35)",
            }
          : {
              backgroundColor: "var(--bg-control)",
              borderTop: "2px solid var(--border-top)",
            }
      }
      className="group relative w-11 h-6 rounded-full transition-[background-color,box-shadow] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer shrink-0"
    >
      <span
        className={`block w-4 h-4 rounded-full bg-white shadow-md will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] ${
          checked
            ? "translate-x-[22px] origin-right group-active:scale-x-[1.18]"
            : "translate-x-[4px] origin-left group-active:scale-x-[1.18]"
        }`}
      />
    </button>
  );
}

export function Settings({
  settings,
  onUpdateSettings,
  onShowToast,
  updateProgress,
  onApplyPendingUpdate,
}: SettingsProps) {
  const [ruleDrawer, setRuleDrawer] = useState<"whitelist" | "blacklist" | "apps" | null>(null);
  const [hudModalOpen, setHudModalOpen] = useState(false);
  const [hoveredHudPos, setHoveredHudPos] = useState<HudPosition | null>(null);
  const [recordingHotkey, setRecordingHotkey] = useState(false);

  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [portDraft, setPortDraft] = useState(String(settings.localPort));
  const [creatingShortcut, setCreatingShortcut] = useState(false);

  useEffect(() => {
    setPortDraft(String(settings.localPort));
  }, [settings.localPort]);

  const [checkingLeak, setCheckingLeak] = useState(false);
  const [leakResult, setLeakResult] = useState<{ ok: boolean; text: string } | null>(null);
  const logsScrollRef = useRef<HTMLDivElement | null>(null);
  const [leakClosing, setLeakClosing] = useState(false);

  const resolvedTheme = (): "dark" | "light" =>
    document.documentElement.classList.contains("light") ? "light" : "dark";

  // Global hotkey recorder listener
  useEffect(() => {
    if (!recordingHotkey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingHotkey(false);
        return;
      }
      const combo = keyEventToShortcut(e);
      if (!combo) return;
      setRecordingHotkey(false);
      void setGlobalHotkey(combo)
        .then(() => {
          onUpdateSettings({ globalHotkey: combo });
          onShowToast(`Горячая клавиша: ${formatHotkeyLabel(combo)}`, "success");
        })
        .catch((err) => {
          onShowToast(String(err), "error");
        });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recordingHotkey, onUpdateSettings, onShowToast]);

  useEffect(() => {
    if (!logsOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const el = logsScrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [logsOpen, logs]);

  const handleClearHotkey = () => {
    setRecordingHotkey(false);
    void setGlobalHotkey(null)
      .then(() => {
        onUpdateSettings({ globalHotkey: null });
        onShowToast("Горячая клавиша отключена", "info");
      })
      .catch((err) => onShowToast(String(err), "error"));
  };

  const handlePreviewHud = (pos: HudPosition) => {
    setHoveredHudPos(pos);
    void showHudNotification({
      connected: true,
      title: "Подключён",
      country: "Poland",
      latencyMs: 23,
      speedMbps: 12.4,
      position: pos,
      preview: true,
      theme: resolvedTheme(),
    });
  };

  const handleLeaveHudGrid = () => {
    setHoveredHudPos(null);
    void hideHudPreview();
  };

  const handleTestHud = () => {
    setHoveredHudPos(null);
    void showHudNotification({
      connected: true,
      title: "Подключён",
      country: "Poland",
      latencyMs: 23,
      speedMbps: 12.4,
      position: settings.hudPosition,
      preview: false,
      theme: resolvedTheme(),
    });
  };

  const handleCreateShortcut = async () => {
    if (creatingShortcut) return;
    setCreatingShortcut(true);
    try {
      const msg = await createDesktopShortcut();
      onShowToast(msg, "success");
    } catch (err) {
      onShowToast(String(err), "error");
    } finally {
      setCreatingShortcut(false);
    }
  };

  const handleOpenLogs = async () => {
    const list = await fetchLogs();
    setLogs(list);
    setLogsOpen(true);
  };

  const handleLeakTest = async () => {
    setCheckingLeak(true);
    setLeakClosing(false);
    setLeakResult(null);
    try {
      const res = await checkCurrentIp();
      if (res.ok) {
        setLeakResult({
          ok: true,
          text: `IP: ${res.exitIp ?? "—"} • ${res.country ?? "—"} (${res.latencyMs ?? 0} ms)`,
        });
      } else {
        setLeakResult({ ok: false, text: `Ошибка: ${res.error ?? "нет сети"}` });
      }
    } catch (err) {
      setLeakResult({ ok: false, text: `Ошибка: ${String(err)}` });
    } finally {
      setCheckingLeak(false);
    }
  };

  const dismissLeakResult = () => {
    setLeakClosing(true);
    window.setTimeout(() => {
      setLeakResult(null);
      setLeakClosing(false);
    }, 150);
  };

  useEffect(() => {
    const num = Number(portDraft);
    if (!Number.isInteger(num) || num < 1024 || num > 65535 || num === settings.localPort) {
      return;
    }
    const timer = window.setTimeout(() => {
      onUpdateSettings({ localPort: num });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [portDraft, settings.localPort, onUpdateSettings]);

  const handlePortChange = (raw: string) => {
    const digits = raw.replace(/\D/g, "").slice(0, 5);
    setPortDraft(digits);
  };

  const handlePortBlur = () => {
    const num = Number(portDraft);
    if (!Number.isInteger(num) || num < 1024 || num > 65535) {
      setPortDraft(String(settings.localPort));
    } else if (num !== settings.localPort) {
      onUpdateSettings({ localPort: num });
    }
  };

  const currentHudMeta =
    HUD_POSITIONS.find((p) => p.id === settings.hudPosition) ?? HUD_POSITIONS[2];

  return (
    <div className="h-full overflow-y-auto px-6 pb-4 pt-0.5">
      {/* Compact 2-Column Bento Settings Grid (fits 920x690 without scrolling) */}
      <div className="grid grid-cols-2 gap-3.5">
        {/* Left Column: Traffic Rules + Diagnostics */}
        <div className="flex flex-col gap-3">
          <section
            className="flex flex-col gap-1.5 animate-card-enter"
            style={{ animationDelay: "0ms" }}
          >
            <div className="flex items-center justify-between px-2">
              <span className="font-num text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                Правила трафика
              </span>
              {settings.routingMode === "global" && (
                <span className="text-[11px] font-semibold text-[var(--warn)] animate-chip-pop">
                  Выкл. в Global
                </span>
              )}
            </div>

            <div className="glass-card rounded-[26px] p-2 flex flex-col gap-1.5">
              <button
                type="button"
                onClick={() => setRuleDrawer("whitelist")}
                className="group pill-row w-full px-3 py-2 flex items-center justify-between gap-2.5 active:scale-[0.985] cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    style={{ backgroundColor: "var(--accent-soft)" }}
                    className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
                  >
                    <ShieldIcon className="w-4 h-4 text-[var(--accent)]" />
                  </div>
                  <div className="text-left min-w-0">
                    <div className="text-[13px] font-bold leading-tight">Whitelist (напрямую)</div>
                    <div className="text-[11px] text-[var(--text-secondary)] truncate">
                      В обход прокси напрямую
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 text-[var(--text-secondary)] shrink-0">
                  <span
                    style={{ backgroundColor: "var(--bg-card)" }}
                    className="text-[11px] font-num font-bold px-2 py-0.5 rounded-full"
                  >
                    {settings.whitelist.length}
                  </span>
                  <ChevronRightIcon className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setRuleDrawer("blacklist")}
                className="group pill-row w-full px-3 py-2 flex items-center justify-between gap-2.5 active:scale-[0.985] cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    style={{ backgroundColor: "var(--danger-soft)" }}
                    className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
                  >
                    <BanIcon className="w-4 h-4 text-[var(--danger)]" />
                  </div>
                  <div className="text-left min-w-0">
                    <div className="text-[13px] font-bold leading-tight">Blacklist (блокировка)</div>
                    <div className="text-[11px] text-[var(--text-secondary)] truncate">
                      Блокировка выбранных сайтов
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 text-[var(--text-secondary)] shrink-0">
                  <span
                    style={{ backgroundColor: "var(--bg-card)" }}
                    className="text-[11px] font-num font-bold px-2 py-0.5 rounded-full"
                  >
                    {settings.blacklist.length}
                  </span>
                  <ChevronRightIcon className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setRuleDrawer("apps")}
                className="group pill-row w-full px-3 py-2 flex items-center justify-between gap-2.5 active:scale-[0.985] cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    style={{ backgroundColor: "var(--success-soft)" }}
                    className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
                  >
                    <RouteIcon className="w-4 h-4 text-[var(--success)]" />
                  </div>
                  <div className="text-left min-w-0">
                    <div className="text-[13px] font-bold leading-tight">Приложения (напрямую)</div>
                    <div className="text-[11px] text-[var(--text-secondary)] truncate">
                      Из списка процессов или вручную
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 text-[var(--text-secondary)] shrink-0">
                  <span
                    style={{ backgroundColor: "var(--bg-card)" }}
                    className="text-[11px] font-num font-bold px-2 py-0.5 rounded-full"
                  >
                    {settings.bypassApps.length}
                  </span>
                  <ChevronRightIcon className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
                </div>
              </button>

              <div className="px-3 py-1.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold leading-tight">
                    Блокировать рекламу и трекеры
                  </div>
                  <div className="text-[10.5px] text-[var(--text-secondary)] truncate">
                    Оффлайн-фильтр доменов (режим Rule)
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.blockAds}
                  onChange={(blockAds) => onUpdateSettings({ blockAds })}
                />
              </div>
            </div>
          </section>

          {/* Diagnostics & System Tools */}
          <section
            className="flex flex-col gap-1.5 animate-card-enter"
            style={{ animationDelay: "70ms" }}
          >
            <span className="px-2 font-num text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Инструменты
            </span>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleOpenLogs()}
                className="pill-control h-[38px] px-3.5 flex items-center justify-center gap-2 text-[12.5px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <LogsIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                Логи ядра
              </button>

              <button
                type="button"
                disabled={checkingLeak}
                onClick={() => void handleLeakTest()}
                className="pill-control h-[38px] px-3.5 flex items-center justify-center gap-2 text-[12.5px] font-semibold cursor-pointer whitespace-nowrap"
              >
                {checkingLeak ? (
                  <SpinnerIcon className="w-3.5 h-3.5 animate-orbit text-[var(--accent)] shrink-0" />
                ) : (
                  <RadarIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                )}
                Тест утечек
              </button>
            </div>

            <button
              type="button"
              disabled={creatingShortcut}
              onClick={() => void handleCreateShortcut()}
              className="pill-control w-full h-[38px] px-4 flex items-center justify-center gap-2 text-[12.5px] font-semibold cursor-pointer"
            >
              {creatingShortcut && (
                <SpinnerIcon className="w-3.5 h-3.5 animate-orbit text-[var(--accent)] shrink-0" />
              )}
              Создать ярлык на рабочем столе
            </button>

            {leakResult && (
              <div
                style={
                  leakResult.ok
                    ? {
                        backgroundColor: "var(--success-soft)",
                        borderTop: "2px solid var(--success-border)",
                        color: "var(--success)",
                      }
                    : {
                        backgroundColor: "var(--danger-soft)",
                        borderTop: "2px solid var(--danger-border-top)",
                        color: "var(--danger)",
                      }
                }
                className={`rounded-full pl-3.5 pr-2 py-1.5 flex items-center justify-between gap-2 text-[11.5px] font-mono ${
                  leakClosing ? "animate-chip-out" : "animate-chip-pop"
                }`}
              >
                <span className="selectable-text truncate" title={leakResult.text}>
                  {leakResult.text}
                </span>
                <button
                  type="button"
                  onClick={dismissLeakResult}
                  aria-label="Скрыть результат"
                  className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-black/15 cursor-pointer shrink-0"
                >
                  <CloseIcon className="w-3 h-3" />
                </button>
              </div>
            )}

            {updateProgress && (
              <div className="glass-card rounded-[24px] p-3 space-y-2 animate-card-enter">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-bold text-[var(--text-primary)]">
                    {updateProgress.version
                      ? `Обновление v${updateProgress.version}`
                      : "Обновление Sweek"}
                  </span>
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
                </div>
                <div
                  style={{ backgroundColor: "var(--bg-control)" }}
                  className="h-1.5 w-full rounded-full overflow-hidden"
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
                <div className="text-[11px] text-[var(--text-secondary)] leading-snug">
                  {updateProgress.message}
                </div>
                {updateProgress.stage === "ready" && (
                  <button
                    type="button"
                    onClick={onApplyPendingUpdate}
                    style={{
                      backgroundColor: "var(--success-soft)",
                      borderTop: "2px solid var(--success-border)",
                      color: "var(--success)",
                    }}
                    className="btn-tactile w-full h-[34px] px-3 rounded-full text-[12px] font-semibold cursor-pointer"
                  >
                    Перезагрузить приложение
                  </button>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Right Column: Network + Application */}
        <div className="flex flex-col gap-3">
          <section
            className="relative z-20 flex flex-col gap-1.5 animate-card-enter"
            style={{ animationDelay: "45ms" }}
          >
            <span className="px-2 font-num text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Сеть
            </span>
            <div className="glass-card rounded-[26px] divide-y divide-[var(--border-glass)]">
              <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold">Локальный порт</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={portDraft}
                  onChange={(e) => handlePortChange(e.target.value)}
                  onBlur={handlePortBlur}
                  className="shlak-input w-24 h-[32px] text-center rounded-full px-3 text-[12.5px] font-num font-bold"
                />
              </div>

              <div className="px-4 py-2 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold">DNS-сервер</span>
                <GlassDropdown
                  value={settings.dnsServer}
                  options={DNS_OPTIONS}
                  onChange={(dnsServer) => onUpdateSettings({ dnsServer })}
                />
              </div>

              <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold">Локальная сеть напрямую</span>
                <ToggleSwitch
                  checked={settings.lanBypass}
                  onChange={(lanBypass) => onUpdateSettings({ lanBypass })}
                />
              </div>

              <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[13px] font-semibold leading-tight">
                    Блокировать QUIC (UDP 443)
                  </div>
                  <div className="text-[10.5px] text-[var(--text-secondary)]">
                    Убирает зависания TCP-прокси без UDP
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.blockQuic}
                  onChange={(blockQuic) => onUpdateSettings({ blockQuic })}
                />
              </div>
            </div>
          </section>

          <section
            className="relative z-10 flex flex-col gap-1.5 animate-card-enter"
            style={{ animationDelay: "100ms" }}
          >
            <span className="px-2 font-num text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Приложение
            </span>
            <div className="glass-card rounded-[26px] divide-y divide-[var(--border-glass)]">
              <div className="px-4 py-2 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold">Тема оформления</span>
                <GlassDropdown
                  value={settings.theme}
                  options={THEME_OPTIONS}
                  onChange={(theme) => onUpdateSettings({ theme })}
                />
              </div>

              {/* Global Hotkey Recorder */}
              <div className="px-4 py-2 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold whitespace-nowrap">Горячая клавиша</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRecordingHotkey((v) => !v)}
                    style={
                      recordingHotkey
                        ? {
                            backgroundColor: "var(--accent-soft)",
                            color: "var(--accent)",
                            borderTop: "2px solid var(--border-accent)",
                          }
                        : undefined
                    }
                    className={`h-[32px] px-3 rounded-full text-[12px] font-num font-bold cursor-pointer whitespace-nowrap ${
                      recordingHotkey ? "btn-tactile animate-pulse" : "pill-control"
                    }`}
                    title="Нажмите и введите комбинацию клавиш (например Ctrl+Shift+V)"
                  >
                    {recordingHotkey
                      ? "Нажмите клавиши..."
                      : formatHotkeyLabel(settings.globalHotkey)}
                  </button>
                  {settings.globalHotkey && (
                    <button
                      type="button"
                      onClick={handleClearHotkey}
                      title="Отключить горячую клавишу"
                      aria-label="Отключить горячую клавишу"
                      className="pill-control w-7 h-7 flex items-center justify-center text-[var(--text-secondary)] hover:!text-[var(--danger)] cursor-pointer shrink-0"
                    >
                      <CloseIcon className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* HUD Notification Row */}
              <div className="px-4 py-2 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold">Уведомления VPN</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setHudModalOpen(true)}
                    className="pill-control h-[30px] px-3 text-[12px] font-semibold flex items-center gap-1.5 cursor-pointer"
                    title="Настроить позицию и протестировать уведомление"
                  >
                    <span className="text-[var(--accent)] text-[13px] leading-none">
                      {currentHudMeta.arrow}
                    </span>
                    <span>Позиция</span>
                  </button>
                  <ToggleSwitch
                    checked={settings.hudEnabled}
                    onChange={(hudEnabled) => onUpdateSettings({ hudEnabled })}
                  />
                </div>
              </div>

              <div className="px-4 py-2 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold">Сворачивать в трей</span>
                <ToggleSwitch
                  checked={settings.minimizeToTray}
                  onChange={(minimizeToTray) => onUpdateSettings({ minimizeToTray })}
                />
              </div>

              <div className="px-4 py-2 flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold">Автозапуск с системой</span>
                <ToggleSwitch
                  checked={settings.autostart}
                  onChange={(autostart) => onUpdateSettings({ autostart })}
                />
              </div>

              <div className="px-4 py-2 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[13px] font-semibold leading-tight">
                    Всегда от администратора
                  </div>
                  <div className="text-[10.5px] text-[var(--text-secondary)]">
                    Для TUN без запросов UAC (Windows)
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.alwaysAdmin}
                  onChange={(alwaysAdmin) => onUpdateSettings({ alwaysAdmin })}
                />
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* AyuGram-style 6-Position HUD Notification Configurator Modal */}
      <AnimatedModal
        open={hudModalOpen}
        onClose={() => {
          setHoveredHudPos(null);
          void hideHudPreview();
          setHudModalOpen(false);
        }}
        maxWidthClass="max-w-[460px]"
      >
        {(requestClose) => {
          const previewPos = hoveredHudPos ?? settings.hudPosition;
          return (
            <div className="p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="font-display text-[15.5px] font-semibold">
                    Уведомления VPN (HUD)
                  </h2>
                  <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
                    Наведите на зону для предпросмотра на экране, кликните для выбора
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    handleLeaveHudGrid();
                    requestClose();
                  }}
                  className="pill-control w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
              </div>

              {/* Miniature Screen 3x2 Interactive Picker (AyuGram style) */}
              <div
                onMouseLeave={handleLeaveHudGrid}
                style={{
                  backgroundColor: "var(--bg-shell)",
                  borderTop: "2px solid var(--border-top-strong)",
                }}
                className="relative rounded-[24px] p-3 grid grid-cols-3 grid-rows-2 gap-2.5 h-[184px]"
              >
                {HUD_POSITIONS.map((pos) => {
                  const active = settings.hudPosition === pos.id;
                  const isHovered = hoveredHudPos === pos.id;
                  return (
                    <button
                      key={pos.id}
                      type="button"
                      onMouseEnter={() => handlePreviewHud(pos.id)}
                      onClick={() => onUpdateSettings({ hudPosition: pos.id })}
                      style={
                        active
                          ? {
                              backgroundColor: "var(--accent-soft)",
                              borderTop: "2px solid var(--border-accent)",
                              boxShadow: "inset 0 0 0 1.5px var(--border-accent)",
                            }
                          : {
                              backgroundColor: "var(--bg-control)",
                              borderTop: "2px solid var(--border-top)",
                            }
                      }
                      className="btn-tactile relative rounded-[18px] p-2.5 flex flex-col items-center justify-center gap-1 cursor-pointer overflow-hidden"
                    >
                      <span
                        className={`text-[18px] leading-none font-bold transition-transform duration-200 ${
                          active || isHovered
                            ? "text-[var(--accent)] scale-110"
                            : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {pos.arrow}
                      </span>
                      <span
                        className={`text-[12px] font-semibold ${
                          active ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
                        }`}
                      >
                        {pos.label}
                      </span>

                      {/* Subtle semi-transparent mini pill indicator inside the hovered cell */}
                      {isHovered && (
                        <span
                          style={{
                            backgroundColor: "var(--bg-card)",
                            borderTop: "1px solid var(--success-border)",
                          }}
                          className="absolute bottom-1.5 px-2 py-0.5 rounded-full text-[9px] font-num text-[var(--success)] opacity-80 animate-chip-pop"
                        >
                          ● 23 ms
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)] px-1">
                <span>
                  Анимация:{" "}
                  <strong className="text-[var(--text-primary)]">
                    {HUD_POSITIONS.find((p) => p.id === previewPos)?.slideHint}
                  </strong>
                </span>
                <span className="font-num text-[11px] opacity-80">60 FPS · автоскрытие 2.7 с</span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleTestHud}
                  className="pill-primary h-[40px] px-4 text-[13px] font-semibold cursor-pointer"
                >
                  Тест уведомления
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleLeaveHudGrid();
                    requestClose();
                  }}
                  className="pill-control h-[40px] px-4 text-[13px] font-semibold cursor-pointer"
                >
                  Готово
                </button>
              </div>
            </div>
          );
        }}
      </AnimatedModal>

      {/* Rule List Drawers */}
      <RuleListDrawer
        open={ruleDrawer === "whitelist"}
        title="Whitelist (напрямую)"
        subtitle="Домены и IP, которые идут в обход прокси (работает в режиме Rule)"
        items={settings.whitelist}
        accent="whitelist"
        onChange={(whitelist) => onUpdateSettings({ whitelist })}
        onClose={() => setRuleDrawer(null)}
      />

      <RuleListDrawer
        open={ruleDrawer === "blacklist"}
        title="Blacklist (блокировка)"
        subtitle="Запросы к этим доменам и IP будут заблокированы (работает в режиме Rule)"
        items={settings.blacklist}
        accent="blacklist"
        onChange={(blacklist) => onUpdateSettings({ blacklist })}
        onClose={() => setRuleDrawer(null)}
      />

      <RuleListDrawer
        open={ruleDrawer === "apps"}
        title="Приложения (напрямую)"
        subtitle="Весь трафик (TCP и UDP) указанных программ пойдёт в обход прокси (режим Rule)"
        items={settings.bypassApps}
        accent="whitelist"
        placeholder="Discord.exe, discord, Telegram.exe..."
        preserveCase
        showRunningProcesses
        emptyText="Список пуст. Выберите процесс ниже или введите имя вручную."
        onChange={(bypassApps) => onUpdateSettings({ bypassApps })}
        onClose={() => setRuleDrawer(null)}
      />

      {/* Logs Modal */}
      <AnimatedModal
        open={logsOpen}
        onClose={() => setLogsOpen(false)}
        maxWidthClass="max-w-[500px]"
      >
        {(requestClose) => (
          <div className="max-h-[75vh] flex flex-col p-6">
            <div className="flex items-center justify-between mb-3.5">
              <span className="font-display text-[15.5px] font-semibold">Логи ядра</span>
              <button
                type="button"
                onClick={requestClose}
                aria-label="Закрыть"
                title="Закрыть"
                className="pill-control w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
            <div
              ref={logsScrollRef}
              style={{
                backgroundColor: "var(--bg-shell)",
                borderTop: "2px solid var(--border-top)",
              }}
              className="flex-1 overflow-y-auto rounded-[24px] p-4 font-mono text-[11.5px] text-[var(--text-secondary)] flex flex-col gap-1 selectable-text"
            >
              {logs.length === 0 && <div className="opacity-70">Логов пока нет</div>}
              {logs.map((line, i) => (
                <div key={i} className="break-all">
                  {line}
                </div>
              ))}
            </div>
          </div>
        )}
      </AnimatedModal>
    </div>
  );
}
