import { useState } from "react";
import { AnimatedModal } from "../components/AnimatedModal";
import {
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  PowerIcon,
  ProxyIcon,
  RouteIcon,
  ShieldIcon,
  SpinnerIcon,
} from "../components/Icons";
import {
  AppSettings,
  CaptureMode,
  ConnectionState,
  ProxyItem,
  RoutingMode,
} from "../types";
import { TrafficGraph } from "../components/TrafficGraph";
import { formatBytes } from "../utils/proxyParser";
import { useLiveStats } from "../utils/liveStats";

interface DashboardProps {
  proxies: ProxyItem[];
  activeProxy: ProxyItem | null;
  connectionState: ConnectionState;
  settings: AppSettings;
  compactMode?: boolean;
  onToggleConnect: () => void;
  onSelectProxy: (id: string) => void;
  onGoToProxies: () => void;
  onGoToSettings: () => void;
  onChangeCaptureMode: (mode: CaptureMode) => void;
  onChangeRoutingMode: (mode: RoutingMode) => void;
}

function formatDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h, m, s].map((v) => String(v).padStart(2, "0")).join(":");
}

export function Dashboard({
  proxies,
  activeProxy,
  connectionState,
  settings,
  compactMode = false,
  onToggleConnect,
  onSelectProxy,
  onGoToProxies,
  onGoToSettings,
  onChangeCaptureMode,
  onChangeRoutingMode,
}: DashboardProps) {
  const { sessionSeconds, downHistory, upHistory, totalDown, totalUp } = useLiveStats();
  const [pickerOpen, setPickerOpen] = useState(false);

  const isConnected = connectionState === "connected";
  const isConnecting = connectionState === "connecting";
  const downSpeed = downHistory[downHistory.length - 1] ?? 0;
  const upSpeed = upHistory[upHistory.length - 1] ?? 0;

  return (
    <div className={`h-full overflow-y-auto ${compactMode ? "px-4 pb-4 pt-1" : "px-6 pb-6 pt-1"}`}>
      {compactMode ? (
        /* Phone-style vertical column filling the compact window */
        <div className="flex flex-col gap-3 h-full min-h-[480px]">
          {/* 1. Compact Connect / Disconnect Card */}
          <div
            className="flex-1 min-h-[210px] glass-card rounded-[26px] p-5 flex flex-col items-center justify-between relative overflow-hidden animate-card-enter"
            style={{ animationDelay: "0ms" }}
          >
            <div
              className={`pointer-events-none absolute -top-10 left-1/2 -translate-x-1/2 w-48 h-48 rounded-full blur-3xl transition-opacity duration-500 ${
                isConnected ? "bg-violet-500/20 opacity-100" : "bg-violet-500/8 opacity-40"
              }`}
            />

            <div className="relative z-10 flex items-center justify-between w-full">
              <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.05] border border-[var(--border-glass)]">
                <span className="relative flex h-2 w-2">
                  {isConnected && (
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  )}
                  <span
                    className={`relative inline-flex rounded-full h-2 w-2 ${
                      isConnected
                        ? "bg-emerald-400"
                        : isConnecting
                          ? "bg-violet-400 animate-pulse"
                          : "bg-zinc-500"
                    }`}
                  />
                </span>
                <span className="text-[11.5px] font-semibold">
                  {isConnected ? "Защищено" : isConnecting ? "Подключение..." : "Отключено"}
                </span>
              </div>
              <span className="text-[13px] font-bold font-mono tracking-wider text-[var(--text-secondary)]">
                {formatDuration(sessionSeconds)}
              </span>
            </div>

            <div className="relative flex items-center justify-center my-1">
              {isConnecting && (
                <span className="absolute w-32 h-32 rounded-full border-2 border-violet-400/55 animate-pulse-ring" />
              )}
              {isConnected && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute w-32 h-32 rounded-full bg-violet-500/35 blur-2xl animate-aura-breathe"
                />
              )}
              <div
                className={`p-2 rounded-full border transition-colors duration-300 ${
                  isConnected
                    ? "border-violet-400/40 bg-violet-500/10"
                    : "border-[var(--border-glass)] bg-white/[0.02]"
                } ${!isConnecting ? "animate-orb-float" : ""}`}
              >
                <button
                  type="button"
                  onClick={onToggleConnect}
                  className={`group relative w-28 h-28 rounded-full flex flex-col items-center justify-center gap-1.5 transition-all duration-200 hover:scale-[1.03] active:scale-[0.93] cursor-pointer border ${
                    isConnected
                      ? "bg-gradient-to-br from-violet-500 via-purple-600 to-indigo-700 border-violet-300/45 text-white shadow-[0_12px_28px_rgba(109,40,217,0.38)]"
                      : isConnecting
                        ? "bg-violet-500/25 border-violet-400/50 text-violet-200"
                        : "bg-white/[0.05] border-white/15 hover:border-violet-400/45 hover:bg-white/[0.09] text-[var(--text-primary)]"
                  }`}
                >
                  {isConnecting ? (
                    <SpinnerIcon className="w-8 h-8 animate-orbit text-violet-300" />
                  ) : (
                    <PowerIcon
                      className={`w-8 h-8 transition-transform duration-200 group-hover:scale-105 ${
                        isConnected ? "scale-105 text-white" : "text-violet-400"
                      }`}
                    />
                  )}
                  <span className="text-[10.5px] font-bold tracking-wider uppercase opacity-95">
                    {isConnected ? "Отключить" : isConnecting ? "Запуск" : "Подключить"}
                  </span>
                </button>
              </div>
            </div>

            <div className="relative z-10 text-[11px] text-[var(--text-secondary)] font-mono truncate max-w-full">
              {activeProxy?.exitIp
                ? `${activeProxy.country ? `${activeProxy.country} • ` : ""}${activeProxy.exitIp}`
                : activeProxy
                  ? `${activeProxy.host}:${activeProxy.port}`
                  : "Прокси не выбран"}
            </div>
          </div>

          {/* 2. Принято / Отдано */}
          <div
            className="grid grid-cols-2 gap-2.5 animate-card-enter"
            style={{ animationDelay: "40ms" }}
          >
            <div className="glass-card rounded-2xl px-3.5 py-2.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                <span className="flex items-center gap-1 font-medium">
                  <span className="text-violet-400">↓</span> Принято
                </span>
                <span className="font-mono text-[10.5px] opacity-80">{formatBytes(totalDown)}</span>
              </div>
              <div className="text-[14px] font-bold font-mono mt-0.5 truncate">
                {formatBytes(downSpeed)}/s
              </div>
            </div>
            <div className="glass-card rounded-2xl px-3.5 py-2.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                <span className="flex items-center gap-1 font-medium">
                  <span className="text-emerald-400">↑</span> Отдано
                </span>
                <span className="font-mono text-[10.5px] opacity-80">{formatBytes(totalUp)}</span>
              </div>
              <div className="text-[14px] font-bold font-mono mt-0.5 truncate">
                {formatBytes(upSpeed)}/s
              </div>
            </div>
          </div>

          {/* 3. Выбор прокси */}
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            style={{ animationDelay: "80ms" }}
            className="group animate-card-enter glass-card glass-card-interactive rounded-2xl px-3.5 py-3 flex items-center justify-between gap-2.5 text-left cursor-pointer w-full"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] border border-[var(--border-accent)] flex items-center justify-center shrink-0">
                <ProxyIcon className="w-4 h-4 text-violet-400" />
              </div>
              <div className="min-w-0">
                <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-secondary)] font-semibold">
                  Прокси
                </div>
                <div className="text-[13px] font-bold truncate">
                  {activeProxy ? activeProxy.name : "Выбрать прокси"}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {activeProxy?.latencyMs != null && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                  {activeProxy.latencyMs} ms
                </span>
              )}
              <ChevronDownIcon className="w-4 h-4 text-[var(--text-secondary)]" />
            </div>
          </button>

          {/* 4. Перехват трафика */}
          <button
            type="button"
            onClick={() =>
              onChangeCaptureMode(settings.captureMode === "tun" ? "system_proxy" : "tun")
            }
            style={{ animationDelay: "120ms" }}
            className="group animate-card-enter glass-card glass-card-interactive rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5 cursor-pointer text-left w-full"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] flex items-center justify-center shrink-0">
                <ShieldIcon className="w-4 h-4 text-violet-400" />
              </div>
              <div className="text-[12px] text-[var(--text-secondary)] font-medium truncate">
                Перехват трафика
              </div>
            </div>
            <span
              key={settings.captureMode}
              className="text-[12.5px] font-bold whitespace-nowrap animate-value-swap"
            >
              {settings.captureMode === "tun" ? "TUN (Весь ПК)" : "System Proxy"}
            </span>
          </button>

          {/* 5. Маршрутизация */}
          <button
            type="button"
            onClick={() =>
              onChangeRoutingMode(settings.routingMode === "rule" ? "global" : "rule")
            }
            style={{ animationDelay: "160ms" }}
            className="group animate-card-enter glass-card glass-card-interactive rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5 cursor-pointer text-left w-full"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] flex items-center justify-center shrink-0">
                <RouteIcon className="w-4 h-4 text-violet-400" />
              </div>
              <div className="text-[12px] text-[var(--text-secondary)] font-medium truncate">
                Маршрутизация
              </div>
            </div>
            <span
              key={settings.routingMode}
              className="text-[12.5px] font-bold whitespace-nowrap animate-value-swap"
            >
              {settings.routingMode === "rule" ? "По правилам" : "Глобальный"}
            </span>
          </button>
        </div>
      ) : (
        /* 4:3 Bento Grid Layout */
        <div className="grid grid-cols-12 gap-4 h-full min-h-[490px]">
          {/* Left Bento Column (5 cols): Hero Connect Orb Card */}
          <div
            className="col-span-5 glass-card rounded-[28px] p-6 flex flex-col items-center justify-between relative overflow-hidden animate-card-enter"
            style={{ animationDelay: "0ms" }}
          >
          {/* Subtle dynamic internal glow when connected */}
          <div
            className={`pointer-events-none absolute -top-14 left-1/2 -translate-x-1/2 w-56 h-56 rounded-full blur-3xl transition-opacity duration-500 ${
              isConnected ? "bg-violet-500/20 opacity-100" : "bg-violet-500/8 opacity-40"
            }`}
          />

          {/* Top status badge with animated state label */}
          <div className="relative z-10 flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/[0.05] border border-[var(--border-glass)]">
            <span className="relative flex h-2 w-2">
              {isConnected && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              )}
              <span
                className={`relative inline-flex rounded-full h-2 w-2 transition-colors duration-200 ${
                  isConnected
                    ? "bg-emerald-400"
                    : isConnecting
                      ? "bg-violet-400 animate-pulse"
                      : "bg-zinc-500"
                }`}
              />
            </span>
            <span
              key={connectionState}
              className="text-[12px] font-semibold tracking-wide animate-value-swap"
            >
              {isConnected ? "Защищено" : isConnecting ? "Подключение..." : "Отключено"}
            </span>
          </div>

          {/* Center Animated Power Orb */}
          <div className="relative flex items-center justify-center my-4">
            {isConnecting && (
              <>
                <span className="absolute w-36 h-36 rounded-full border-2 border-violet-400/55 animate-pulse-ring" />
                <span
                  className="absolute w-36 h-36 rounded-full border-2 border-violet-400/35 animate-pulse-ring"
                  style={{ animationDelay: "0.55s" }}
                />
              </>
            )}

            {/* GPU-composited breathing aura when connected */}
            {isConnected && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute w-40 h-40 rounded-full bg-violet-500/35 blur-2xl animate-aura-breathe"
              />
            )}

            {/* Outer decorative glass ring */}
            <div
              className={`p-2.5 rounded-full border transition-colors duration-300 ${
                isConnected
                  ? "border-violet-400/40 bg-violet-500/10"
                  : "border-[var(--border-glass)] bg-white/[0.02]"
              } ${!isConnecting ? "animate-orb-float" : ""}`}
            >
              <button
                type="button"
                onClick={onToggleConnect}
                className={`group relative w-36 h-36 rounded-full flex flex-col items-center justify-center gap-2 transition-all duration-200 hover:scale-[1.03] active:scale-[0.93] cursor-pointer border ${
                  isConnected
                    ? "bg-gradient-to-br from-violet-500 via-purple-600 to-indigo-700 border-violet-300/45 text-white shadow-[0_14px_32px_rgba(109,40,217,0.38)]"
                    : isConnecting
                      ? "bg-violet-500/25 border-violet-400/50 text-violet-200"
                      : "bg-white/[0.05] border-white/15 hover:border-violet-400/45 hover:bg-white/[0.09] text-[var(--text-primary)] shadow-[inset_0_1px_1px_rgba(255,255,255,0.14)]"
                }`}
              >
                {isConnecting ? (
                  <SpinnerIcon className="w-10 h-10 animate-orbit text-violet-300" />
                ) : (
                  <PowerIcon
                    className={`w-10 h-10 transition-transform duration-200 group-hover:scale-105 ${
                      isConnected ? "scale-105 text-white" : "text-violet-400"
                    }`}
                  />
                )}
                <span
                  key={connectionState}
                  className="text-[11px] font-bold tracking-widest uppercase opacity-95 animate-value-swap"
                >
                  {isConnected ? "Отключить" : isConnecting ? "Запуск" : "Подключить"}
                </span>
              </button>
            </div>
          </div>

          {/* Session Timer & Exit IP footer */}
          <div className="relative z-10 flex flex-col items-center gap-1">
            <div className="text-[20px] font-bold font-mono tracking-wider">
              {formatDuration(sessionSeconds)}
            </div>
            <div
              key={activeProxy?.id ?? "none"}
              className="text-[11.5px] text-[var(--text-secondary)] font-mono animate-value-swap"
            >
              {activeProxy?.exitIp
                ? `${activeProxy.country ? `${activeProxy.country} • ` : ""}${activeProxy.exitIp}`
                : activeProxy
                  ? `${activeProxy.host}:${activeProxy.port}`
                  : "Прокси не выбран"}
            </div>
          </div>
        </div>

        {/* Right Bento Column (7 cols): Traffic + Proxy Selector + Quick Controls */}
        <div className="col-span-7 flex flex-col gap-4">
          {/* 1. Traffic Speed & Live Sparklines */}
          <div className="animate-card-enter" style={{ animationDelay: "50ms" }}>
            <TrafficGraph
              downHistory={downHistory}
              upHistory={upHistory}
              totalDown={totalDown}
              totalUp={totalUp}
            />
          </div>

          {/* 2. Current Proxy Selector Card */}
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="group animate-card-enter glass-card glass-card-interactive rounded-[26px] p-4 flex items-center justify-between gap-3.5 text-left cursor-pointer w-full"
            style={{ animationDelay: "100ms" }}
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] border border-[var(--border-accent)] flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105">
                <ProxyIcon className="w-6 h-6 text-violet-400" />
              </div>
              <div key={activeProxy?.id ?? "empty"} className="min-w-0 animate-value-swap">
                <div className="text-[11px] uppercase tracking-wider text-[var(--text-secondary)] font-semibold">
                  Текущий прокси
                </div>
                {activeProxy ? (
                  <>
                    <div className="text-[15px] font-bold truncate mt-0.5">
                      {activeProxy.name}
                    </div>
                    <div className="text-[12px] font-mono text-[var(--text-secondary)] truncate">
                      SOCKS5 • {activeProxy.host}:{activeProxy.port}
                    </div>
                  </>
                ) : (
                  <div className="text-[14px] font-semibold text-violet-400 mt-0.5">
                    Выбрать или добавить прокси
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {activeProxy?.speedMbps != null && (
                <span className="px-2.5 py-1 rounded-full text-[12px] font-mono bg-[var(--accent-soft)] text-violet-300 border border-[var(--border-accent)]">
                  {activeProxy.speedMbps.toFixed(1)} МБ/с
                </span>
              )}
              {activeProxy?.latencyMs != null && (
                <span className="flex items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-mono bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                  <BoltIcon className="w-3.5 h-3.5" />
                  {activeProxy.latencyMs} ms
                </span>
              )}
              <div className="w-8 h-8 rounded-full bg-white/[0.05] group-hover:bg-white/[0.1] flex items-center justify-center transition-colors">
                <ChevronDownIcon
                  className={`w-4 h-4 text-[var(--text-secondary)] transition-transform duration-200 ${
                    pickerOpen ? "rotate-180 text-violet-400" : ""
                  }`}
                />
              </div>
            </div>
          </button>

          {/* 3. Capture & Routing Mode Bento Cards with animated value swaps */}
          <div
            className="grid grid-cols-2 gap-3.5 animate-card-enter"
            style={{ animationDelay: "150ms" }}
          >
            <button
              type="button"
              onClick={() =>
                onChangeCaptureMode(settings.captureMode === "tun" ? "system_proxy" : "tun")
              }
              title="Нажмите, чтобы переключить: TUN (Весь ПК) или System Proxy"
              className="group glass-card glass-card-interactive rounded-[24px] p-4 flex items-center gap-3 cursor-pointer text-left"
            >
              <div
                key={settings.captureMode}
                className="w-10 h-10 rounded-2xl bg-[var(--accent-soft)] flex items-center justify-center shrink-0 animate-icon-pop"
              >
                <ShieldIcon className="w-5 h-5 text-violet-400" />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] text-[var(--text-secondary)] font-medium">
                  Перехват трафика
                </div>
                <div
                  key={settings.captureMode}
                  className="text-[13.5px] font-bold truncate mt-0.5 animate-value-swap"
                >
                  {settings.captureMode === "tun" ? "TUN (Весь ПК)" : "System Proxy"}
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() =>
                onChangeRoutingMode(settings.routingMode === "rule" ? "global" : "rule")
              }
              title="Rule — с Whitelist/Blacklist; Global — чистый прокси без списков"
              className="group glass-card glass-card-interactive rounded-[24px] p-4 flex items-center gap-3 cursor-pointer text-left"
            >
              <div
                key={settings.routingMode}
                className="w-10 h-10 rounded-2xl bg-[var(--accent-soft)] flex items-center justify-center shrink-0 animate-icon-pop"
              >
                <RouteIcon className="w-5 h-5 text-violet-400" />
              </div>
              <div className="min-w-0">
                <div className="text-[11px] text-[var(--text-secondary)] font-medium">
                  Маршрутизация
                </div>
                <div
                  key={settings.routingMode}
                  className="text-[13.5px] font-bold truncate mt-0.5 animate-value-swap"
                >
                  {settings.routingMode === "rule" ? "Rule (Списки)" : "Global (Весь)"}
                </div>
              </div>
            </button>
          </div>

          {/* 4. Compact Rules Summary Pill */}
          <button
            type="button"
            onClick={onGoToSettings}
            className="animate-card-enter glass-card glass-card-interactive rounded-[22px] px-4 py-3.5 flex items-center justify-between gap-3 text-[12.5px] cursor-pointer mt-auto"
            style={{ animationDelay: "200ms" }}
          >
            <span
              key={settings.routingMode}
              className="text-[var(--text-secondary)] font-medium whitespace-nowrap truncate animate-value-swap"
            >
              Списки ({settings.routingMode === "rule" ? "активны" : "выкл. в Global"})
            </span>
            <div className="flex items-center gap-2 font-mono text-[12px] shrink-0">
              <span className="px-3 py-1 rounded-full bg-[var(--accent-soft)] text-violet-300 whitespace-nowrap">
                Whitelist: {settings.whitelist.length}
              </span>
              <span className="px-3 py-1 rounded-full bg-red-500/15 text-red-300 whitespace-nowrap">
                Blacklist: {settings.blacklist.length}
              </span>
            </div>
          </button>
        </div>
      </div>
      )}

      {/* Glass Proxy Picker Modal with smooth enter AND exit */}
      <AnimatedModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        maxWidthClass="max-w-[440px]"
      >
        {(requestClose) => (
          <div className="max-h-[75vh] flex flex-col p-5">
            <div className="flex items-center justify-between mb-3.5 px-1">
              <span className="text-[15.5px] font-bold">Выбрать прокси</span>
              <button
                type="button"
                onClick={requestClose}
                className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-90 transition-all cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            {proxies.length === 0 ? (
              <div className="py-8 flex flex-col items-center gap-3 text-center">
                <p className="text-[13px] text-[var(--text-secondary)]">
                  Вы ещё не добавили ни одного прокси
                </p>
                <button
                  type="button"
                  onClick={() => {
                    requestClose();
                    window.setTimeout(onGoToProxies, 160);
                  }}
                  className="btn-tactile px-5 py-2.5 rounded-full text-[13px] font-semibold bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white shadow-lg shadow-violet-600/25 cursor-pointer"
                >
                  Перейти в Прокси
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-2 overflow-y-auto pr-1">
                {proxies.map((item) => {
                  const selected = item.id === activeProxy?.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectProxy(item.id);
                        requestClose();
                      }}
                      className={`rounded-2xl px-4 py-3 flex items-center justify-between gap-2 text-left transition-all active:scale-[0.985] cursor-pointer border ${
                        selected
                          ? "bg-[var(--accent-soft)] border-[var(--border-accent)]"
                          : "bg-white/[0.03] border-[var(--border-glass)] hover:bg-white/[0.07]"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[14px] font-semibold truncate">{item.name}</div>
                        <div className="text-[12px] font-mono text-[var(--text-secondary)] truncate">
                          SOCKS5 • {item.host}:{item.port}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {item.latencyMs != null && (
                          <span className="text-[12px] font-mono text-emerald-400">
                            {item.latencyMs} ms
                          </span>
                        )}
                        {selected && (
                          <CheckIcon className="w-4 h-4 text-violet-400 animate-icon-pop" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </AnimatedModal>
    </div>
  );
}
