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
import { AppSettings, DnsServer, ThemeMode, UpdateProgress } from "../types";
import { RuleListDrawer } from "../components/RuleListDrawer";
import { checkCurrentIp, createDesktopShortcut, fetchLogs } from "../utils/tauri";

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
  const [ruleDrawer, setRuleDrawer] = useState<"whitelist" | "blacklist" | "apps" | null>(null);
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

  useEffect(() => {
    if (!logsOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const el = logsScrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [logsOpen, logs]);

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

  return (
    <div className="h-full overflow-y-auto px-6 pb-6 pt-1">
      {/* 2-Column 4:3 Bento Settings Grid */}
      <div className="grid grid-cols-2 gap-4">
        {/* Left Column: Traffic Rules + Diagnostics */}
        <div className="flex flex-col gap-4">
          <section
            className="flex flex-col gap-2.5 animate-card-enter"
            style={{ animationDelay: "0ms" }}
          >
            <div className="flex items-center justify-between px-2">
              <span className="font-num text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                Правила трафика
              </span>
              {settings.routingMode === "global" && (
                <span className="text-[11.5px] font-semibold text-[var(--warn)] animate-chip-pop">
                  Выкл. в Global
                </span>
              )}
            </div>

            <div className="glass-card rounded-[32px] p-2.5 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => setRuleDrawer("whitelist")}
                className="group pill-row w-full px-3.5 py-3 flex items-center justify-between gap-3 active:scale-[0.985] cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    style={{ backgroundColor: "var(--accent-soft)" }}
                    className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
                  >
                    <ShieldIcon className="w-5 h-5 text-[var(--accent)]" />
                  </div>
                  <div className="text-left min-w-0">
                    <div className="text-[14px] font-bold">Whitelist (напрямую)</div>
                    <div className="text-[12px] text-[var(--text-secondary)] truncate">
                      В обход прокси через обычный трафик
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[var(--text-secondary)] shrink-0">
                  <span
                    style={{ backgroundColor: "var(--bg-card)" }}
                    className="text-[12px] font-num font-bold px-2.5 py-0.5 rounded-full"
                  >
                    {settings.whitelist.length}
                  </span>
                  <ChevronRightIcon className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setRuleDrawer("blacklist")}
                className="group pill-row w-full px-3.5 py-3 flex items-center justify-between gap-3 active:scale-[0.985] cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    style={{ backgroundColor: "var(--danger-soft)" }}
                    className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
                  >
                    <BanIcon className="w-5 h-5 text-[var(--danger)]" />
                  </div>
                  <div className="text-left min-w-0">
                    <div className="text-[14px] font-bold">Blacklist (блокировка)</div>
                    <div className="text-[12px] text-[var(--text-secondary)] truncate">
                      Запросы к этим сайтам блокируются
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[var(--text-secondary)] shrink-0">
                  <span
                    style={{ backgroundColor: "var(--bg-card)" }}
                    className="text-[12px] font-num font-bold px-2.5 py-0.5 rounded-full"
                  >
                    {settings.blacklist.length}
                  </span>
                  <ChevronRightIcon className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setRuleDrawer("apps")}
                className="group pill-row w-full px-3.5 py-3 flex items-center justify-between gap-3 active:scale-[0.985] cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    style={{ backgroundColor: "var(--success-soft)" }}
                    className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
                  >
                    <RouteIcon className="w-5 h-5 text-[var(--success)]" />
                  </div>
                  <div className="text-left min-w-0">
                    <div className="text-[14px] font-bold">Приложения (напрямую)</div>
                    <div className="text-[12px] text-[var(--text-secondary)] truncate">
                      Выбор из запущенных процессов или вручную
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[var(--text-secondary)] shrink-0">
                  <span
                    style={{ backgroundColor: "var(--bg-card)" }}
                    className="text-[12px] font-num font-bold px-2.5 py-0.5 rounded-full"
                  >
                    {settings.bypassApps.length}
                  </span>
                  <ChevronRightIcon className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                </div>
              </button>

              <div className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-semibold">Блокировать рекламу и трекеры</div>
                  <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                    Встроенный фильтр рекламных доменов (режим Rule)
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.blockAds}
                  onChange={(blockAds) => onUpdateSettings({ blockAds })}
                />
              </div>
            </div>
          </section>

          {/* Diagnostics */}
          <section
            className="flex flex-col gap-2.5 animate-card-enter"
            style={{ animationDelay: "90ms" }}
          >
            <span className="px-2 font-num text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Диагностика
            </span>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleOpenLogs()}
                className="pill-control h-[44px] px-4 flex items-center justify-center gap-2 text-[13.5px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <LogsIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                Логи ядра
              </button>

              <button
                type="button"
                disabled={checkingLeak}
                onClick={() => void handleLeakTest()}
                className="pill-control h-[44px] px-4 flex items-center justify-center gap-2 text-[13.5px] font-semibold cursor-pointer whitespace-nowrap"
              >
                {checkingLeak ? (
                  <SpinnerIcon className="w-4 h-4 animate-orbit text-[var(--accent)] shrink-0" />
                ) : (
                  <RadarIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                )}
                Тест утечек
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
                className={`rounded-full pl-4 pr-2.5 py-2.5 flex items-center justify-between gap-2 text-[12px] font-mono ${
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
                  title="Скрыть"
                  className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-black/15 active:scale-90 transition-all cursor-pointer shrink-0"
                >
                  <CloseIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {updateProgress && (
              <div className="glass-card rounded-[28px] p-4 space-y-2.5 animate-card-enter">
                <div className="flex items-center justify-between gap-2 text-[13px]">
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

                {/* Progress bar */}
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

        {/* Right Column: Network + Application */}
        <div className="flex flex-col gap-4">
          <section
            className="relative z-20 flex flex-col gap-2.5 animate-card-enter"
            style={{ animationDelay: "55ms" }}
          >
            <span className="px-2 font-num text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Сеть
            </span>
            <div className="glass-card rounded-[32px] divide-y divide-[var(--border-glass)]">
              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold">Локальный порт</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={portDraft}
                  onChange={(e) => handlePortChange(e.target.value)}
                  onBlur={handlePortBlur}
                  className="shlak-input w-24 h-[36px] text-center rounded-full px-3 text-[13px] font-num font-bold"
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold">DNS-сервер</span>
                <GlassDropdown
                  value={settings.dnsServer}
                  options={DNS_OPTIONS}
                  onChange={(dnsServer) => onUpdateSettings({ dnsServer })}
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold">Локальная сеть напрямую</span>
                <ToggleSwitch
                  checked={settings.lanBypass}
                  onChange={(lanBypass) => onUpdateSettings({ lanBypass })}
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <div>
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

          <section
            className="relative z-10 flex flex-col gap-2.5 animate-card-enter"
            style={{ animationDelay: "130ms" }}
          >
            <span className="px-2 font-num text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Приложение
            </span>
            <div className="glass-card rounded-[32px] divide-y divide-[var(--border-glass)]">
              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[14px] font-semibold">Тема оформления</span>
                <GlassDropdown
                  value={settings.theme}
                  options={THEME_OPTIONS}
                  onChange={(theme) => onUpdateSettings({ theme })}
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <div>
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
                <span className="text-[14px] font-semibold">Автозапуск с системой</span>
                <ToggleSwitch
                  checked={settings.autostart}
                  onChange={(autostart) => onUpdateSettings({ autostart })}
                />
              </div>

              <div className="px-5 py-3.5 flex items-center justify-between gap-3">
                <div>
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
