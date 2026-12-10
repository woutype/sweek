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
import { checkCurrentIp, fetchLogs } from "../utils/tauri";

interface SettingsProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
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
      className={`group relative w-12 h-7 rounded-full border transition-all duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer shrink-0 ${
        checked
          ? "bg-[var(--accent)] border-violet-400/50 shadow-[0_0_12px_rgba(139,92,246,0.35)]"
          : "bg-white/[0.08] border-[var(--border-glass)] hover:bg-white/[0.12]"
      }`}
    >
      <span
        className={`block h-5 rounded-full bg-white shadow-md transition-all duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] w-5 group-active:w-6 ${
          checked
            ? "translate-x-[22px] group-active:translate-x-[18px]"
            : "translate-x-[3px]"
        }`}
      />
    </button>
  );
}

export function Settings({
  settings,
  onUpdateSettings,
  updateProgress,
  onApplyPendingUpdate,
}: SettingsProps) {
  const [ruleDrawer, setRuleDrawer] = useState<"whitelist" | "blacklist" | "apps" | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [portDraft, setPortDraft] = useState(String(settings.localPort));

  useEffect(() => {
    setPortDraft(String(settings.localPort));
  }, [settings.localPort]);

  const [checkingLeak, setCheckingLeak] = useState(false);
  const [leakResult, setLeakResult] = useState<{ ok: boolean; text: string } | null>(null);
  const logsScrollRef = useRef<HTMLDivElement | null>(null);
  const [leakClosing, setLeakClosing] = useState(false);

  // Newest log lines are at the bottom: show them right away when the modal opens.
  useEffect(() => {
    if (!logsOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const el = logsScrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [logsOpen, logs]);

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
            className="flex flex-col gap-2 animate-card-enter"
            style={{ animationDelay: "0ms" }}
          >
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                Правила трафика
              </span>
              {settings.routingMode === "global" && (
                <span className="text-[11px] font-medium text-amber-400 animate-chip-pop">
                  Выкл. в Global
                </span>
              )}
            </div>

            <div className="glass-card rounded-[26px] overflow-hidden divide-y divide-[var(--border-glass)]">
              <button
                type="button"
                onClick={() => setRuleDrawer("whitelist")}
                className="group w-full px-4 py-4 flex items-center justify-between gap-3 hover:bg-white/[0.05] active:scale-[0.99] transition-all cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-2xl bg-[var(--accent-soft)] flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105">
                    <ShieldIcon className="w-5 h-5 text-violet-400" />
                  </div>
                  <div className="text-left min-w-0">
                    <div className="text-[13.5px] font-semibold">Whitelist (напрямую)</div>
                    <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                      В обход прокси через обычный трафик
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[var(--text-secondary)] shrink-0">
                  <span className="text-[12px] font-mono px-2.5 py-0.5 rounded-full bg-white/[0.06]">
                    {settings.whitelist.length}
                  </span>
                  <ChevronRightIcon className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setRuleDrawer("blacklist")}
                className="group w-full px-4 py-4 flex items-center justify-between gap-3 hover:bg-white/[0.05] active:scale-[0.99] transition-all cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-2xl bg-red-500/15 flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105">
                    <BanIcon className="w-5 h-5 text-red-400" />
                  </div>
                  <div className="text-left min-w-0">
                    <div className="text-[13.5px] font-semibold">Blacklist (блокировка)</div>
                    <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                      Запросы к этим сайтам блокируются
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[var(--text-secondary)] shrink-0">
                  <span className="text-[12px] font-mono px-2.5 py-0.5 rounded-full bg-white/[0.06]">
                    {settings.blacklist.length}
                  </span>
                  <ChevronRightIcon className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setRuleDrawer("apps")}
                className="group w-full px-4 py-4 flex items-center justify-between gap-3 hover:bg-white/[0.05] active:scale-[0.99] transition-all cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105">
                    <RouteIcon className="w-5 h-5 text-emerald-400" />
                  </div>
                  <div className="text-left min-w-0">
                    <div className="text-[13.5px] font-semibold">Приложения (напрямую)</div>
                    <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                      Исключения по процессу (Discord.exe и др.)
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[var(--text-secondary)] shrink-0">
                  <span className="text-[12px] font-mono px-2.5 py-0.5 rounded-full bg-white/[0.06]">
                    {settings.bypassApps.length}
                  </span>
                  <ChevronRightIcon className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
                </div>
              </button>
            </div>
          </section>

          {/* Diagnostics */}
          <section
            className="flex flex-col gap-2 animate-card-enter"
            style={{ animationDelay: "70ms" }}
          >
            <span className="px-1 text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Диагностика
            </span>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => void handleOpenLogs()}
                className="glass-card glass-card-interactive rounded-2xl py-3.5 px-4 flex items-center justify-center gap-2 text-[13px] font-semibold cursor-pointer whitespace-nowrap"
              >
                <LogsIcon className="w-4 h-4 text-violet-400 shrink-0" />
                Логи ядра
              </button>

              <button
                type="button"
                disabled={checkingLeak}
                onClick={() => void handleLeakTest()}
                className="glass-card glass-card-interactive rounded-2xl py-3.5 px-4 flex items-center justify-center gap-2 text-[13px] font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {checkingLeak ? (
                  <SpinnerIcon className="w-4 h-4 animate-orbit text-violet-400 shrink-0" />
                ) : (
                  <RadarIcon className="w-4 h-4 text-violet-400 shrink-0" />
                )}
                Тест утечек
              </button>
            </div>

            {leakResult && (
              <div
                className={`glass-card rounded-2xl pl-4 pr-2.5 py-2.5 flex items-center justify-between gap-2 text-[12px] font-mono ${
                  leakResult.ok
                    ? "text-emerald-700 dark:text-emerald-300 border-emerald-500/25"
                    : "text-red-600 dark:text-red-300 border-red-500/30"
                } ${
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
                  className="w-6 h-6 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-90 transition-all cursor-pointer shrink-0"
                >
                  <CloseIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {updateProgress && (
              <div className="glass-card rounded-2xl p-3.5 space-y-2.5 border border-[var(--border-accent)] animate-card-enter">
                <div className="flex items-center justify-between gap-2 text-[12.5px]">
                  <span className="font-semibold text-[var(--text-primary)]">
                    {updateProgress.version
                      ? `Обновление v${updateProgress.version}`
                      : "Обновление Sweek"}
                  </span>
                  <span
                    className={`font-mono font-semibold ${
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

                {/* Progress bar */}
                <div className="h-2 w-full rounded-full bg-black/25 dark:bg-white/[0.08] overflow-hidden">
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

                <div className="text-[11.5px] text-[var(--text-secondary)] leading-snug">
                  {updateProgress.message}
                </div>

                {updateProgress.stage === "ready" && (
                  <button
                    type="button"
                    onClick={onApplyPendingUpdate}
                    className="btn-tactile w-full py-2.5 px-4 rounded-xl text-[12.5px] font-semibold bg-emerald-500 hover:bg-emerald-600 text-white shadow-lg shadow-emerald-500/20 cursor-pointer"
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
            className="relative z-20 flex flex-col gap-2 animate-card-enter"
            style={{ animationDelay: "50ms" }}
          >
            <span className="px-1 text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Сеть
            </span>
            <div className="glass-card rounded-[26px] divide-y divide-[var(--border-glass)]">
              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[13.5px] font-medium">Локальный порт</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={portDraft}
                  onChange={(e) => handlePortChange(e.target.value)}
                  onBlur={handlePortBlur}
                  className="w-24 text-center rounded-full bg-white/[0.06] hover:bg-white/[0.09] border border-[var(--border-glass)] focus:border-[var(--border-accent)] focus:bg-[var(--accent-soft)] px-3 py-1.5 text-[12.5px] font-mono font-medium transition-all"
                />
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[13.5px] font-medium">DNS-сервер</span>
                <GlassDropdown
                  value={settings.dnsServer}
                  options={DNS_OPTIONS}
                  onChange={(dnsServer) => onUpdateSettings({ dnsServer })}
                />
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[13.5px] font-medium">Локальная сеть напрямую</span>
                <ToggleSwitch
                  checked={settings.lanBypass}
                  onChange={(lanBypass) => onUpdateSettings({ lanBypass })}
                />
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-[13.5px] font-medium">Блокировать QUIC (UDP 443)</div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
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
            className="relative z-10 flex flex-col gap-2 animate-card-enter"
            style={{ animationDelay: "100ms" }}
          >
            <span className="px-1 text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
              Приложение
            </span>
            <div className="glass-card rounded-[26px] divide-y divide-[var(--border-glass)]">
              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[13.5px] font-medium">Тема оформления</span>
                <GlassDropdown
                  value={settings.theme}
                  options={THEME_OPTIONS}
                  onChange={(theme) => onUpdateSettings({ theme })}
                />
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-[13.5px] font-medium">Сворачивать в трей</div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    Экономит RAM в фоне
                  </div>
                </div>
                <ToggleSwitch
                  checked={settings.minimizeToTray}
                  onChange={(minimizeToTray) => onUpdateSettings({ minimizeToTray })}
                />
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <span className="text-[13.5px] font-medium">Автозапуск с системой</span>
                <ToggleSwitch
                  checked={settings.autostart}
                  onChange={(autostart) => onUpdateSettings({ autostart })}
                />
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-[13.5px] font-medium">Всегда от администратора</div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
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

      {/* Rule List Drawers with smooth enter AND exit */}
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
        emptyText="Список пуст. Введите имя процесса (например Discord.exe) или путь."
        onChange={(bypassApps) => onUpdateSettings({ bypassApps })}
        onClose={() => setRuleDrawer(null)}
      />

      {/* Logs Modal with smooth enter AND exit */}
      <AnimatedModal
        open={logsOpen}
        onClose={() => setLogsOpen(false)}
        maxWidthClass="max-w-[500px]"
      >
        {(requestClose) => (
          <div className="max-h-[75vh] flex flex-col p-5">
            <div className="flex items-center justify-between mb-3">
              <span className="text-[15px] font-bold">Логи ядра</span>
              <button
                type="button"
                onClick={requestClose}
                aria-label="Закрыть"
                title="Закрыть"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-90 transition-all cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
            <div
              ref={logsScrollRef}
              className="flex-1 overflow-y-auto rounded-2xl bg-black/30 border border-[var(--border-glass)] p-3.5 font-mono text-[11.5px] text-[var(--text-secondary)] flex flex-col gap-1 selectable-text"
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
