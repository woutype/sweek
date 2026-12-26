import { useEffect, useRef, useState } from "react";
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
import { formatBytes, formatSpeed, protocolLabel } from "../utils/proxyParser";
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
  const [shockwaveKey, setShockwaveKey] = useState(0);
  const goToProxiesTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (goToProxiesTimerRef.current) {
        window.clearTimeout(goToProxiesTimerRef.current);
      }
    };
  }, []);

  const isConnected = connectionState === "connected";
  const isConnecting = connectionState === "connecting";
  const downSpeed = downHistory[downHistory.length - 1] ?? 0;
  const upSpeed = upHistory[upHistory.length - 1] ?? 0;

  const handleOrbClick = () => {
    setShockwaveKey((k) => k + 1);
    onToggleConnect();
  };

  return (
    <div className={`h-full overflow-y-auto ${compactMode ? "px-4 pb-4 pt-1" : "px-6 pb-6 pt-1"}`}>
      {compactMode ? (
        /* Phone-style vertical column filling the compact window */
        <div className="flex flex-col gap-3 h-full min-h-[480px]">
          {/* 1. Compact Connect / Disconnect Card */}
          <div
            className="flex-1 min-h-[210px] glass-card rounded-[32px] p-5 flex flex-col items-center justify-between relative overflow-hidden animate-card-enter"
            style={{ animationDelay: "0ms" }}
          >
            <div className="relative z-10 flex items-center justify-between w-full">
              <div
                style={{
                  backgroundColor: isConnected
                    ? "var(--success-soft)"
                    : isConnecting
                      ? "var(--accent-soft)"
                      : "var(--bg-control)",
                  borderTop: "2px solid var(--border-top)",
                }}
                className="flex items-center gap-2 px-3.5 py-1.5 rounded-full transition-colors duration-250"
              >
                <span className="relative flex h-2 w-2">
                  {isConnected && (
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--success)] opacity-75" />
                  )}
                  <span
                    className={`relative inline-flex rounded-full h-2 w-2 ${
                      isConnected
                        ? "bg-[var(--success)]"
                        : isConnecting
                          ? "bg-[var(--accent)] animate-pulse"
                          : "bg-[var(--text-secondary)]/60"
                    }`}
                  />
                </span>
                <span
                  className={`text-[12px] font-semibold ${
                    isConnected
                      ? "text-[var(--success)]"
                      : isConnecting
                        ? "text-[var(--accent)]"
                        : "text-[var(--text-secondary)]"
                  }`}
                >
                  {isConnected ? "Защищено" : isConnecting ? "Подключение..." : "Отключено"}
                </span>
              </div>
              <span className="text-[13.5px] font-bold font-num tracking-wider text-[var(--text-secondary)]">
                {formatDuration(sessionSeconds)}
              </span>
            </div>

            <div className="relative flex items-center justify-center my-1">
              {shockwaveKey > 0 && (
                <span
                  key={shockwaveKey}
                  className="pointer-events-none absolute w-32 h-32 rounded-full border-2 border-[var(--accent)] animate-shockwave"
                />
              )}
              {isConnecting && (
                <span className="pointer-events-none absolute w-32 h-32 rounded-full border-2 border-[var(--accent)]/60 animate-pulse-ring" />
              )}
              <div className={`orb-ring p-2.5 ${isConnected ? "is-connected" : ""}`}>
                <button
                  type="button"
                  onClick={handleOrbClick}
                  className={`orb-btn group relative w-28 h-28 flex flex-col items-center justify-center gap-1.5 cursor-pointer ${
                    isConnected ? "is-connected" : isConnecting ? "is-connecting" : "is-idle"
                  }`}
                >
                  {isConnecting ? (
                    <SpinnerIcon className="w-8 h-8 animate-orbit text-[var(--accent)]" />
                  ) : (
                    <PowerIcon
                      className={`w-8 h-8 transition-transform duration-200 group-hover:scale-105 ${
                        isConnected ? "scale-105 text-white" : "text-[var(--accent)]"
                      }`}
                    />
                  )}
                  <span className="font-display text-[9.5px] font-semibold tracking-wider uppercase opacity-95">
                    {isConnected ? "Отключить" : isConnecting ? "Запуск" : "Подключить"}
                  </span>
                </button>
              </div>
            </div>

            <div className="relative z-10 text-[11.5px] text-[var(--text-secondary)] font-mono truncate max-w-full">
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
            style={{ animationDelay: "60ms" }}
          >
            <div className="glass-card rounded-[24px] px-3.5 py-2.5">
              <div className="flex items-center justify-between text-[11.5px] text-[var(--text-secondary)]">
                <span className="flex items-center gap-1 font-semibold">
                  <span className="text-[var(--accent)]">↓</span> Принято
                </span>
                <span className="font-num text-[10.5px] opacity-80">{formatBytes(totalDown)}</span>
              </div>
              <div className="text-[14px] font-bold font-num mt-0.5 truncate">
                {formatSpeed(downSpeed)}
              </div>
            </div>
            <div className="glass-card rounded-[24px] px-3.5 py-2.5">
              <div className="flex items-center justify-between text-[11.5px] text-[var(--text-secondary)]">
                <span className="flex items-center gap-1 font-semibold">
                  <span className="text-[var(--success)]">↑</span> Отдано
                </span>
                <span className="font-num text-[10.5px] opacity-80">{formatBytes(totalUp)}</span>
              </div>
              <div className="text-[14px] font-bold font-num mt-0.5 truncate">
                {formatSpeed(upSpeed)}
              </div>
            </div>
          </div>

          {/* 3. Выбор прокси */}
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            style={{ animationDelay: "110ms" }}
            className="group animate-card-enter glass-card glass-card-interactive rounded-[24px] px-3.5 py-3 flex items-center justify-between gap-2.5 text-left cursor-pointer w-full"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                style={{
                  backgroundColor: "var(--accent-soft)",
                  borderTop: "2px solid var(--border-accent)",
                }}
                className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
              >
                <ProxyIcon className="w-4 h-4 text-[var(--accent)]" />
              </div>
              <div className="min-w-0">
                <div className="text-[10.5px] uppercase tracking-wider text-[var(--text-secondary)] font-semibold">
                  Прокси
                </div>
                <div className="text-[13.5px] font-bold truncate">
                  {activeProxy ? activeProxy.name : "Выбрать прокси"}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {activeProxy?.latencyMs != null && (
                <span
                  style={{
                    backgroundColor: "var(--success-soft)",
                    color: "var(--success)",
                  }}
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-num font-bold"
                >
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
            style={{ animationDelay: "160ms" }}
            className="group animate-card-enter glass-card glass-card-interactive rounded-[24px] px-3.5 py-2.5 flex items-center justify-between gap-2.5 cursor-pointer text-left w-full"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                style={{ backgroundColor: "var(--accent-soft)" }}
                className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
              >
                <ShieldIcon className="w-4 h-4 text-[var(--accent)]" />
              </div>
              <div className="text-[12.5px] text-[var(--text-secondary)] font-semibold truncate">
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
            style={{ animationDelay: "210ms" }}
            className="group animate-card-enter glass-card glass-card-interactive rounded-[24px] px-3.5 py-2.5 flex items-center justify-between gap-2.5 cursor-pointer text-left w-full"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                style={{ backgroundColor: "var(--accent-soft)" }}
                className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
              >
                <RouteIcon className="w-4 h-4 text-[var(--accent)]" />
              </div>
              <div className="text-[12.5px] text-[var(--text-secondary)] font-semibold truncate">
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
            className="col-span-5 glass-card rounded-[36px] p-6 flex flex-col items-center justify-between relative overflow-hidden animate-card-enter"
            style={{ animationDelay: "0ms" }}
          >
            {/* Top status pill with animated state label */}
            <div
              style={{
                backgroundColor: isConnected
                  ? "var(--success-soft)"
                  : isConnecting
                    ? "var(--accent-soft)"
                    : "var(--bg-control)",
                borderTop: "2px solid var(--border-top)",
              }}
              className="relative z-10 flex items-center gap-2 px-4 py-1.5 rounded-full transition-colors duration-250"
            >
              <span className="relative flex h-2 w-2">
                {isConnected && (
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--success)] opacity-75" />
                )}
                <span
                  className={`relative inline-flex rounded-full h-2 w-2 transition-colors duration-200 ${
                    isConnected
                      ? "bg-[var(--success)]"
                      : isConnecting
                        ? "bg-[var(--accent)] animate-pulse"
                        : "bg-[var(--text-secondary)]/60"
                  }`}
                />
              </span>
              <span
                key={connectionState}
                className={`text-[12.5px] font-semibold tracking-wide animate-value-swap ${
                  isConnected
                    ? "text-[var(--success)]"
                    : isConnecting
                      ? "text-[var(--accent)]"
                      : "text-[var(--text-secondary)]"
                }`}
              >
                {isConnected ? "Защищено" : isConnecting ? "Подключение..." : "Отключено"}
              </span>
            </div>

            {/* Center Shlak-style Buzzer Ring Power Orb */}
            <div className="relative flex items-center justify-center my-4">
              {shockwaveKey > 0 && (
                <>
                  <span
                    key={`sw1-${shockwaveKey}`}
                    className="pointer-events-none absolute w-40 h-40 rounded-full border-2 border-[var(--accent)] animate-shockwave"
                  />
                  <span
                    key={`sw2-${shockwaveKey}`}
                    style={{ animationDelay: "120ms" }}
                    className="pointer-events-none absolute w-40 h-40 rounded-full border-2 border-[var(--accent)]/60 animate-shockwave"
                  />
                </>
              )}

              {isConnecting && (
                <>
                  <span className="pointer-events-none absolute w-40 h-40 rounded-full border-2 border-[var(--accent)]/65 animate-pulse-ring" />
                  <span
                    className="pointer-events-none absolute w-40 h-40 rounded-full border-2 border-[var(--accent)]/35 animate-pulse-ring"
                    style={{ animationDelay: "0.55s" }}
                  />
                </>
              )}

              {/* Outer ring */}
              <div className={`orb-ring p-3 ${isConnected ? "is-connected" : ""}`}>
                <button
                  type="button"
                  onClick={handleOrbClick}
                  className={`orb-btn group relative w-36 h-36 flex flex-col items-center justify-center gap-2 cursor-pointer ${
                    isConnected ? "is-connected" : isConnecting ? "is-connecting" : "is-idle"
                  }`}
                >
                  {isConnecting ? (
                    <SpinnerIcon className="w-10 h-10 animate-orbit text-[var(--accent)]" />
                  ) : (
                    <PowerIcon
                      className={`w-10 h-10 transition-transform duration-200 group-hover:scale-110 ${
                        isConnected ? "scale-105 text-white" : "text-[var(--accent)]"
                      }`}
                    />
                  )}
                  <span
                    key={connectionState}
                    className="font-display text-[10px] font-semibold tracking-wider uppercase opacity-95 animate-value-swap"
                  >
                    {isConnected ? "Отключить" : isConnecting ? "Запуск" : "Подключить"}
                  </span>
                </button>
              </div>
            </div>

            {/* Session Timer & Exit IP footer */}
            <div className="relative z-10 flex flex-col items-center gap-1.5">
              <div className="text-[22px] font-bold font-num tracking-wider">
                {formatDuration(sessionSeconds)}
              </div>
              <div
                key={activeProxy?.id ?? "none"}
                style={{
                  backgroundColor: "var(--bg-control)",
                  borderTop: "2px solid var(--border-top)",
                }}
                className="px-3.5 py-1 rounded-full text-[11.5px] text-[var(--text-secondary)] font-mono animate-value-swap max-w-full truncate"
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
            <div className="animate-card-enter" style={{ animationDelay: "70ms" }}>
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
              className="group animate-card-enter glass-card glass-card-interactive rounded-[30px] p-4 flex items-center justify-between gap-3.5 text-left cursor-pointer w-full"
              style={{ animationDelay: "130ms" }}
            >
              <div className="flex items-center gap-3.5 min-w-0">
                <div
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    borderTop: "2px solid var(--border-accent)",
                  }}
                  className="w-12 h-12 rounded-full flex items-center justify-center shrink-0 transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-hover:scale-105 group-hover:-rotate-6"
                >
                  <ProxyIcon className="w-6 h-6 text-[var(--accent)]" />
                </div>
                <div key={activeProxy?.id ?? "empty"} className="min-w-0 animate-value-swap">
                  <div className="text-[11px] uppercase tracking-wider text-[var(--text-secondary)] font-semibold">
                    Текущий прокси
                  </div>
                  {activeProxy ? (
                    <>
                      <div className="font-display text-[14px] font-semibold truncate mt-0.5">
                        {activeProxy.name}
                      </div>
                      <div className="text-[12px] font-mono text-[var(--text-secondary)] truncate">
                        {protocolLabel(activeProxy.protocol)} • {activeProxy.host}:{activeProxy.port}
                      </div>
                    </>
                  ) : (
                    <div className="text-[14.5px] font-semibold text-[var(--accent)] mt-0.5">
                      Выбрать или добавить прокси
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {activeProxy?.speedMbps != null && (
                  <span
                    style={{
                      backgroundColor: "var(--accent-soft)",
                      color: "var(--accent)",
                    }}
                    className="px-3 py-1 rounded-full text-[12px] font-num font-bold"
                  >
                    {activeProxy.speedMbps.toFixed(1)} МБ/с
                  </span>
                )}
                {activeProxy?.latencyMs != null && (
                  <span
                    style={{
                      backgroundColor: "var(--success-soft)",
                      color: "var(--success)",
                    }}
                    className="flex items-center gap-1 px-3 py-1 rounded-full text-[12px] font-num font-bold"
                  >
                    <BoltIcon className="w-3.5 h-3.5" />
                    {activeProxy.latencyMs} ms
                  </span>
                )}
                <div
                  style={{
                    backgroundColor: "var(--bg-control)",
                    borderTop: "2px solid var(--border-top)",
                  }}
                  className="w-9 h-9 rounded-full flex items-center justify-center transition-colors group-hover:bg-[var(--bg-control-active)]"
                >
                  <ChevronDownIcon
                    className={`w-4 h-4 text-[var(--text-secondary)] transition-transform duration-200 ${
                      pickerOpen ? "rotate-180 text-[var(--accent)]" : ""
                    }`}
                  />
                </div>
              </div>
            </button>

            {/* 3. Capture & Routing Mode Bento Cards with animated value swaps */}
            <div
              className="grid grid-cols-2 gap-3.5 animate-card-enter"
              style={{ animationDelay: "190ms" }}
            >
              <button
                type="button"
                onClick={() =>
                  onChangeCaptureMode(settings.captureMode === "tun" ? "system_proxy" : "tun")
                }
                title="Нажмите, чтобы переключить: TUN (Весь ПК) или System Proxy"
                className="group glass-card glass-card-interactive rounded-[28px] p-4 flex items-center gap-3 cursor-pointer text-left"
              >
                <div
                  key={settings.captureMode}
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    borderTop: "2px solid var(--border-accent)",
                  }}
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 animate-icon-pop"
                >
                  <ShieldIcon className="w-5 h-5 text-[var(--accent)]" />
                </div>
                <div className="min-w-0">
                  <div className="text-[11.5px] text-[var(--text-secondary)] font-semibold">
                    Перехват трафика
                  </div>
                  <div
                    key={settings.captureMode}
                    className="text-[14px] font-bold truncate mt-0.5 animate-value-swap"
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
                className="group glass-card glass-card-interactive rounded-[28px] p-4 flex items-center gap-3 cursor-pointer text-left"
              >
                <div
                  key={settings.routingMode}
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    borderTop: "2px solid var(--border-accent)",
                  }}
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 animate-icon-pop"
                >
                  <RouteIcon className="w-5 h-5 text-[var(--accent)]" />
                </div>
                <div className="min-w-0">
                  <div className="text-[11.5px] text-[var(--text-secondary)] font-semibold">
                    Маршрутизация
                  </div>
                  <div
                    key={settings.routingMode}
                    className="text-[14px] font-bold truncate mt-0.5 animate-value-swap"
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
              className="animate-card-enter glass-card glass-card-interactive rounded-full px-5 py-3 flex items-center justify-between gap-3 text-[13px] cursor-pointer mt-auto"
              style={{ animationDelay: "250ms" }}
            >
              <span
                key={settings.routingMode}
                className="text-[var(--text-secondary)] font-semibold whitespace-nowrap truncate animate-value-swap"
              >
                Списки ({settings.routingMode === "rule" ? "активны" : "выкл. в Global"})
              </span>
              <div className="flex items-center gap-2 font-num font-bold text-[12px] shrink-0">
                <span
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                  className="px-3 py-1 rounded-full whitespace-nowrap"
                >
                  Whitelist: {settings.whitelist.length}
                </span>
                <span
                  style={{
                    backgroundColor: "var(--danger-soft)",
                    color: "var(--danger)",
                  }}
                  className="px-3 py-1 rounded-full whitespace-nowrap"
                >
                  Blacklist: {settings.blacklist.length}
                </span>
              </div>
            </button>
          </div>
        </div>
      )}

      {/* Proxy Picker Modal with Shlak pill rows */}
      <AnimatedModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        maxWidthClass="max-w-[440px]"
      >
        {(requestClose) => (
          <div className="max-h-[75vh] flex flex-col p-6">
            <div className="flex items-center justify-between mb-4">
              <span className="font-display text-[15.5px] font-semibold">Выбрать прокси</span>
              <button
                type="button"
                onClick={requestClose}
                className="pill-control w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            {proxies.length === 0 ? (
              <div className="py-8 flex flex-col items-center gap-4 text-center">
                <p className="text-[13.5px] text-[var(--text-secondary)]">
                  Вы ещё не добавили ни одного прокси
                </p>
                <button
                  type="button"
                  onClick={() => {
                    requestClose();
                    if (goToProxiesTimerRef.current) {
                      window.clearTimeout(goToProxiesTimerRef.current);
                    }
                    goToProxiesTimerRef.current = window.setTimeout(() => {
                      goToProxiesTimerRef.current = null;
                      onGoToProxies();
                    }, 160);
                  }}
                  className="pill-primary h-[42px] px-6 text-[13.5px] font-semibold cursor-pointer"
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
                      style={
                        selected
                          ? {
                              backgroundColor: "var(--accent-soft)",
                              boxShadow: "inset 0 0 0 1.5px var(--border-accent)",
                            }
                          : undefined
                      }
                      className={`pill-row px-5 py-3 flex items-center justify-between gap-2 text-left active:scale-[0.98] cursor-pointer ${
                        selected ? "" : ""
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[14.5px] font-bold truncate">{item.name}</div>
                        <div className="text-[12px] font-mono text-[var(--text-secondary)] truncate">
                          {protocolLabel(item.protocol)} • {item.host}:{item.port}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {item.latencyMs != null && (
                          <span className="text-[12px] font-num font-bold text-[var(--success)]">
                            {item.latencyMs} ms
                          </span>
                        )}
                        {selected && (
                          <CheckIcon className="w-4 h-4 text-[var(--accent)] animate-icon-pop" />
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
