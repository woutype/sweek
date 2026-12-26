import { useEffect, useRef, useState } from "react";
import { AnimatedModal } from "../components/AnimatedModal";
import { HUD_POSITIONS, HudConfigModal } from "../components/HudConfigModal";
import { CloseIcon, LogsIcon, RadarIcon, SpinnerIcon } from "../components/Icons";
import { GlassDropdown } from "../components/GlassDropdown";
import { AppSettings, DnsServer, ThemeMode, UpdateProgress } from "../types";
import {
  checkCurrentIp,
  createDesktopShortcut,
  fetchLogs,
  setGlobalHotkey,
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
  if (mods.length === 0) return null;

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
      className="group relative w-12 h-7 rounded-full transition-[background-color,box-shadow] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer shrink-0"
    >
      <span
        className={`block w-5 h-5 rounded-full bg-white shadow-md will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] ${
          checked
            ? "translate-x-[23px] origin-right group-active:scale-x-[1.18]"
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
  const [hudModalOpen, setHudModalOpen] = useState(false);
  const [hudOriginRect, setHudOriginRect] = useState<DOMRect | null>(null);
  const hudBtnRef = useRef<HTMLButtonElement | null>(null);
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
  const leakTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (leakTimerRef.current) window.clearTimeout(leakTimerRef.current);
    };
  }, []);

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

  const handleOpenHudModal = () => {
    if (hudBtnRef.current) {
      setHudOriginRect(hudBtnRef.current.getBoundingClientRect());
    }
    setHudModalOpen(true);
  };

  const handleClearHotkey = () => {
    setRecordingHotkey(false);
    void setGlobalHotkey(null)
      .then(() => {
        onUpdateSettings({ globalHotkey: null });
        onShowToast("Горячая клавиша отключена", "info");
      })
      .catch((err) => onShowToast(String(err), "error"));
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
    if (leakTimerRef.current) {
      window.clearTimeout(leakTimerRef.current);
      leakTimerRef.current = null;
    }
    setCheckingLeak(true);
    setLeakClosing(false);
    setLeakResult(null);
    try {
      const res = await checkCurrentIp();
      if (res.ok) {
        setLeakResult({
          ok: true,
          text: `Внешний IP: ${res.exitIp ?? "—"} • ${res.country ?? "—"} (${res.latencyMs ?? 0} ms)`,
        });
      } else {
        setLeakResult({ ok: false, text: `Ошибка проверки: ${res.error ?? "нет сети"}` });
      }
    } catch (err) {
      setLeakResult({ ok: false, text: `Ошибка проверки: ${String(err)}` });
    } finally {
      setCheckingLeak(false);
    }
  };

  const dismissLeakResult = () => {
    setLeakClosing(true);
    if (leakTimerRef.current) window.clearTimeout(leakTimerRef.current);
    leakTimerRef.current = window.setTimeout(() => {
      leakTimerRef.current = null;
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
    HUD_POSITIONS.find((p) => p.id === settings.hudPosition) ?? HUD_POSITIONS[5];

  return (
    <div className="h-full overflow-y-auto px-6 pb-6 pt-1">
      {/* Spacious 2-Column Settings Grid (Rules moved to its own Sidebar tab) */}
      <div className="grid grid-cols-2 gap-4">
        {/* Left Column: Network + Tools */}
        <div className="flex flex-col gap-4">
          <section
            className="relative z-20 flex flex-col gap-2.5 animate-card-enter"
            style={{ animationDelay: "0ms" }}
          >
            <span className="px-2 font-num text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Сеть
            </span>
            <div className="glass-card rounded-[32px] divide-y divide-[var(--border-glass)]">
              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold min-w-0 truncate">Локальный порт</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={portDraft}
                  onChange={(e) => handlePortChange(e.target.value)}
                  onBlur={handlePortBlur}
                  className="shlak-input w-24 shrink-0 h-[36px] text-center rounded-full px-3 text-[13px] font-num font-bold"
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold min-w-0 truncate">DNS-сервер</span>
                <GlassDropdown
                  value={settings.dnsServer}
                  options={DNS_OPTIONS}
                  onChange={(dnsServer) => onUpdateSettings({ dnsServer })}
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold min-w-0">Локальная сеть напрямую</span>
                <ToggleSwitch
                  checked={settings.lanBypass}
                  onChange={(lanBypass) => onUpdateSettings({ lanBypass })}
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold">Блокировать QUIC (UDP 443)</div>
                  <div className="text-[11.5px] text-[var(--text-secondary)]">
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

          {/* Diagnostics & System Tools */}
          <section
            className="flex flex-col gap-2.5 animate-card-enter"
            style={{ animationDelay: "70ms" }}
          >
            <span className="px-2 font-num text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Инструменты
            </span>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleOpenLogs()}
                className="pill-control h-[42px] px-3 flex items-center justify-center gap-2 text-[13px] font-semibold cursor-pointer min-w-0"
              >
                <LogsIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span className="truncate">Логи ядра</span>
              </button>

              <button
                type="button"
                disabled={checkingLeak}
                onClick={() => void handleLeakTest()}
                className="pill-control h-[42px] px-3 flex items-center justify-center gap-2 text-[13px] font-semibold cursor-pointer min-w-0"
              >
                {checkingLeak ? (
                  <SpinnerIcon className="w-4 h-4 animate-orbit text-[var(--accent)] shrink-0" />
                ) : (
                  <RadarIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                )}
                <span className="truncate">Тест утечек</span>
              </button>
            </div>

            <button
              type="button"
              disabled={creatingShortcut}
              onClick={() => void handleCreateShortcut()}
              className="pill-control w-full h-[42px] px-4 flex items-center justify-center gap-2 text-[13.5px] font-semibold cursor-pointer"
            >
              {creatingShortcut && (
                <SpinnerIcon className="w-4 h-4 animate-orbit text-[var(--accent)] shrink-0" />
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
                className={`rounded-full pl-4 pr-2.5 py-2 flex items-center justify-between gap-2 text-[12px] font-mono ${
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
                  className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-black/15 cursor-pointer shrink-0"
                >
                  <CloseIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {updateProgress && (
              <div className="glass-card rounded-[28px] p-4 space-y-2.5 animate-card-enter">
                <div className="flex items-center justify-between gap-2 text-[13px]">
                  <span className="font-bold text-[var(--text-primary)] min-w-0 truncate">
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
                <div className="text-[12px] text-[var(--text-secondary)] leading-snug">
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
                    className="btn-tactile w-full h-[40px] px-4 rounded-full text-[13px] font-semibold cursor-pointer"
                  >
                    Перезагрузить приложение
                  </button>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Right Column: Application */}
        <div className="flex flex-col gap-4">
          <section
            className="relative z-10 flex flex-col gap-2.5 animate-card-enter"
            style={{ animationDelay: "55ms" }}
          >
            <span className="px-2 font-num text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Приложение
            </span>
            <div className="glass-card rounded-[32px] divide-y divide-[var(--border-glass)]">
              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold min-w-0 truncate">Тема оформления</span>
                <GlassDropdown
                  value={settings.theme}
                  options={THEME_OPTIONS}
                  onChange={(theme) => onUpdateSettings({ theme })}
                />
              </div>

              {/* Global Hotkey Recorder */}
              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold min-w-0 truncate">Горячая клавиша</span>
                <div className="flex items-center gap-1.5 shrink-0 min-w-0">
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
                    className={`h-[34px] px-3.5 max-w-[165px] truncate rounded-full text-[12.5px] font-num font-bold cursor-pointer whitespace-nowrap ${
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
                      className="pill-control w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] hover:!text-[var(--danger)] cursor-pointer shrink-0"
                    >
                      <CloseIcon className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* HUD Notification Row with Morphing Origin Button */}
              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold min-w-0 truncate">Уведомления VPN</span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    ref={hudBtnRef}
                    type="button"
                    onClick={handleOpenHudModal}
                    className="pill-control h-[34px] px-3.5 text-[12.5px] font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    title="Настроить позицию, длительность и протестировать уведомление"
                  >
                    <span className="text-[var(--accent)] text-[14px] leading-none">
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

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold">Сворачивать в трей</div>
                  <div className="text-[11.5px] text-[var(--text-secondary)]">
                    Экономит RAM в фоне
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.minimizeToTray}
                  onChange={(minimizeToTray) => onUpdateSettings({ minimizeToTray })}
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold min-w-0">Автозапуск с системой</span>
                <ToggleSwitch
                  checked={settings.autostart}
                  onChange={(autostart) => onUpdateSettings({ autostart })}
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold">Всегда от администратора</div>
                  <div className="text-[11.5px] text-[var(--text-secondary)]">
                    Запоминает права в системе для TUN (Windows)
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

      {/* Morphing HUD Configurator Modal (expands smoothly from the "Позиция" pill button) */}
      <HudConfigModal
        open={hudModalOpen}
        originRect={hudOriginRect}
        position={settings.hudPosition}
        animMs={settings.hudAnimMs}
        stayMs={settings.hudStayMs}
        onChangePosition={(hudPosition) => onUpdateSettings({ hudPosition })}
        onChangeTiming={(patch) => onUpdateSettings(patch)}
        onClose={() => setHudModalOpen(false)}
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
