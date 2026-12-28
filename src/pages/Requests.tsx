import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatedModal } from "../components/AnimatedModal";
import {
  BanIcon,
  CheckIcon,
  CloseIcon,
  RadarIcon,
  RequestsIcon,
  ShieldIcon,
  TrashIcon,
} from "../components/Icons";
import type { AppSettings, ConnectionEntry, ConnectionState } from "../types";
import { formatBytes, parseRuleEntries } from "../utils/proxyParser";
import { closeAllConnections, fetchConnections } from "../utils/tauri";

interface RequestsProps {
  connectionState: ConnectionState;
  settings: AppSettings;
  onUpdateSettings: (updater: (prev: AppSettings) => AppSettings) => void;
  onShowToast: (msg: string, type?: "success" | "error" | "info") => void;
}

const PAGE_SIZE = 150;

function getRootDomain(host: string): string | null {
  const clean = host.trim().toLowerCase();
  if (!clean || /^[\d.]+$/.test(clean) || clean.includes(":")) {
    return null;
  }
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return null;
  return parts.slice(-2).join(".");
}

function normalizeRuleHost(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\*\./, "")
    .replace(/^\.+/, "");
}

function getProcessBasename(processPath: string): string {
  const parts = processPath.trim().split(/[/\\]/);
  return parts[parts.length - 1] || processPath.trim();
}

export function Requests({
  connectionState,
  settings,
  onUpdateSettings,
  onShowToast,
}: RequestsProps) {
  const [connections, setConnections] = useState<ConnectionEntry[]>([]);
  const [search, setSearch] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<ConnectionEntry | null>(null);
  const [ruleInput, setRuleInput] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [isVisible, setIsVisible] = useState(() =>
    typeof document !== "undefined" ? !document.hidden : true
  );

  const isConnected = connectionState === "connected";
  const isConnectedRef = useRef(isConnected);
  isConnectedRef.current = isConnected;
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      setIsVisible(!document.hidden);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [search]);

  const refreshConnections = useCallback(async (isCancelled?: () => boolean) => {
    if (!isConnectedRef.current) {
      setConnections([]);
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const list = await fetchConnections();
      if (!mountedRef.current || !isConnectedRef.current || isCancelled?.()) return;
      setConnections(list);
    } catch {
      // Keep last known list if core is momentarily restarting
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!isConnected) {
      setConnections([]);
      return;
    }
    if (!isVisible) return;
    let cancelled = false;
    const isCancelled = () => cancelled;
    void refreshConnections(isCancelled);
    if (!autoRefresh) {
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setInterval(() => {
      void refreshConnections(isCancelled);
    }, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isConnected, autoRefresh, isVisible, refreshConnections]);

  const handleManualRefresh = async () => {
    if (!isConnected || loading) return;
    setLoading(true);
    try {
      await refreshConnections();
    } finally {
      setLoading(false);
    }
  };

  const handleCloseAll = async () => {
    if (!isConnected) return;
    try {
      await closeAllConnections();
      setConnections([]);
      onShowToast("Все активные соединения закрыты", "info");
    } catch (err) {
      onShowToast(`Не удалось закрыть соединения: ${String(err)}`, "error");
    }
  };

  const openRuleModal = (entry: ConnectionEntry) => {
    setSelected(entry);
    setRuleInput(entry.host);
  };

  const whitelistSet = useMemo(
    () => new Set(settings.whitelist.map(normalizeRuleHost)),
    [settings.whitelist]
  );
  const blacklistSet = useMemo(
    () => new Set(settings.blacklist.map(normalizeRuleHost)),
    [settings.blacklist]
  );

  const getHostRuleStatus = useCallback(
    (host: string): "whitelist" | "blacklist" | null => {
      const clean = normalizeRuleHost(host);
      if (!clean) return null;
      if (blacklistSet.has(clean)) return "blacklist";
      if (whitelistSet.has(clean)) return "whitelist";
      for (const item of blacklistSet) {
        if (clean.endsWith(`.${item}`)) return "blacklist";
      }
      for (const item of whitelistSet) {
        if (clean.endsWith(`.${item}`)) return "whitelist";
      }
      return null;
    },
    [blacklistSet, whitelistSet]
  );

  const filteredConnections = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return connections;
    return connections.filter(
      (c) =>
        c.host.toLowerCase().includes(q) ||
        c.process.toLowerCase().includes(q) ||
        c.chains.some((ch) => ch.toLowerCase().includes(q)) ||
        c.network.toLowerCase().includes(q) ||
        c.inboundType.toLowerCase().includes(q)
    );
  }, [connections, search]);

  const addRule = (target: "whitelist" | "blacklist", closeModal: () => void) => {
    const parsed = parseRuleEntries(ruleInput)[0] ?? "";
    const clean = normalizeRuleHost(parsed);
    if (!clean) {
      onShowToast("Укажите домен или IP-адрес", "error");
      return;
    }

    onUpdateSettings((prev) => {
      const nextWhite = prev.whitelist.filter((x) => normalizeRuleHost(x) !== clean);
      const nextBlack = prev.blacklist.filter((x) => normalizeRuleHost(x) !== clean);
      if (target === "whitelist") {
        nextWhite.push(clean);
      } else {
        nextBlack.push(clean);
      }
      return {
        ...prev,
        whitelist: nextWhite,
        blacklist: nextBlack,
      };
    });

    onShowToast(
      target === "whitelist"
        ? `Добавлено в белый список: ${clean}`
        : `Добавлено в чёрный список: ${clean}`,
      "success"
    );
    closeModal();
  };

  const rootSuggestion = selected ? getRootDomain(selected.host) : null;

  return (
    <div className="h-full flex flex-col px-6 pb-5 pt-1 gap-3.5 overflow-hidden animate-tab-enter">
      {/* Toolbar */}
      <div className="glass-card rounded-[28px] p-3.5 flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[200px]">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск по домену, IP, процессу..."
            className="shlak-input w-full h-[38px] pl-4 pr-9 rounded-full text-[13.5px]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              title="Очистить поиск"
              aria-label="Очистить поиск"
            >
              <CloseIcon className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span
            style={{
              backgroundColor: "var(--bg-control)",
              borderTop: "2px solid var(--border-top)",
            }}
            className="h-[38px] px-3.5 rounded-full text-[12px] font-num font-bold text-[var(--text-secondary)] inline-flex items-center whitespace-nowrap"
          >
            {filteredConnections.length} активн.
          </span>

          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            aria-pressed={autoRefresh}
            style={
              autoRefresh
                ? {
                    backgroundColor: "var(--success-soft)",
                    borderTop: "2px solid var(--success-border)",
                    color: "var(--success)",
                  }
                : undefined
            }
            className={`h-[38px] px-3.5 rounded-full text-[12.5px] font-semibold flex items-center gap-2 whitespace-nowrap cursor-pointer ${
              autoRefresh ? "btn-tactile" : "pill-control text-[var(--text-secondary)]"
            }`}
            title="Автообновление каждую секунду"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                autoRefresh && isConnected
                  ? "bg-[var(--success)] animate-pulse"
                  : autoRefresh
                    ? "bg-[var(--success)]/55"
                    : "bg-[var(--text-secondary)]/60"
              }`}
            />
            Авто
          </button>

          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={!isConnected || loading}
            className="pill-control h-[38px] px-3.5 text-[12.5px] font-semibold whitespace-nowrap cursor-pointer"
          >
            {loading ? "Обновл..." : "Обновить"}
          </button>

          <button
            type="button"
            onClick={handleCloseAll}
            disabled={!isConnected || connections.length === 0}
            style={{
              backgroundColor: "var(--danger-soft)",
              borderTop: "2px solid var(--danger-border-top)",
              color: "var(--danger)",
            }}
            className="btn-tactile h-[38px] px-3.5 rounded-full text-[12.5px] font-semibold flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap cursor-pointer"
            title="Закрыть все активные соединения"
          >
            <TrashIcon className="w-3.5 h-3.5" />
            Сбросить
          </button>
        </div>
      </div>

      {/* Mode info banner if global */}
      {settings.routingMode === "global" && (
        <div
          style={{
            backgroundColor: "var(--warn-soft)",
            borderTop: "2px solid var(--warn-border)",
            color: "var(--warn)",
          }}
          className="rounded-[24px] px-5 py-2.5 text-[12.5px] font-medium flex items-center justify-between gap-3 animate-chip-pop"
        >
          <span>
            Сейчас выбран режим <strong>Глобальный (Global)</strong>. Белый и чёрный списки
            применяются только в режиме <strong>По правилам (Rule)</strong>.
          </span>
        </div>
      )}

      {/* Connections list */}
      {!isConnected ? (
        <div className="glass-card rounded-[32px] p-11 text-center space-y-2.5 animate-card-enter">
          <div
            style={{
              backgroundColor: "var(--bg-control)",
              borderTop: "2px solid var(--border-top-strong)",
            }}
            className="w-14 h-14 rounded-[22px] text-[var(--accent)] flex items-center justify-center mx-auto mb-1"
          >
            <RequestsIcon className="w-6 h-6" />
          </div>
          <p className="font-display text-[15.5px] font-semibold text-[var(--text-primary)]">
            Прокси не подключён
          </p>
          <p className="text-[13px] text-[var(--text-secondary)] max-w-sm mx-auto leading-relaxed">
            Подключитесь к прокси на главной вкладке, чтобы видеть все проходящие запросы и
            добавлять домены в белый или чёрный список.
          </p>
        </div>
      ) : filteredConnections.length === 0 ? (
        <div className="glass-card rounded-[32px] p-11 text-center space-y-2.5 animate-card-enter">
          <div
            style={{
              backgroundColor: "var(--bg-control)",
              borderTop: "2px solid var(--border-top-strong)",
            }}
            className="w-14 h-14 rounded-[22px] text-[var(--text-secondary)] flex items-center justify-center mx-auto mb-1"
          >
            <RadarIcon className="w-6 h-6" />
          </div>
          <p className="font-display text-[15.5px] font-semibold text-[var(--text-primary)]">
            {search ? "Ничего не найдено" : "Нет активных соединений"}
          </p>
          <p className="text-[13px] text-[var(--text-secondary)] max-w-sm mx-auto leading-relaxed">
            {search
              ? "Попробуйте изменить поисковый запрос."
              : "Откройте любой сайт или приложение — активные соединения появятся здесь автоматически."}
          </p>
        </div>
      ) : (
        <div className="glass-card rounded-[30px] overflow-hidden flex-1 min-h-0 flex flex-col animate-card-enter">
          {/* Header row + status legend */}
          <div className="grid grid-cols-12 gap-2 px-5 py-3 text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)] border-b border-[var(--border-glass)] shrink-0 items-center">
            <div className="col-span-4">Хост / Домен</div>
            <div className="col-span-2">Сеть</div>
            <div className="col-span-3 flex items-center gap-2">
              <span>Статус</span>
              <span className="inline-flex items-center gap-1.5 normal-case tracking-normal font-normal text-[10px]">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--success)]" title="Через прокси" />
                <span
                  className="w-1.5 h-1.5 rounded-full bg-[var(--text-primary)]"
                  title="Без прокси (напрямую)"
                />
                <span
                  className="w-1.5 h-1.5 rounded-full bg-[var(--danger)]"
                  title="Заблокирован (чёрный список)"
                />
              </span>
            </div>
            <div className="col-span-3 text-right">Трафик</div>
          </div>

          <div className="divide-y divide-[var(--border-glass)] flex-1 min-h-0 overflow-y-auto">
            {filteredConnections.slice(0, visibleLimit).map((conn) => {
              const ruleStatus = getHostRuleStatus(conn.host);
              const chainLower = (conn.chains[0] || "").toLowerCase();
              const listStatus = settings.routingMode === "rule" ? ruleStatus : null;
              const isBlocked =
                chainLower === "block" ||
                chainLower === "reject" ||
                (!chainLower && listStatus === "blacklist");
              const isDirect =
                !isBlocked &&
                (chainLower === "direct" || (!chainLower && listStatus === "whitelist"));

              const statusMeta = isBlocked
                ? {
                    label: "Заблокирован",
                    style: {
                      backgroundColor: "var(--danger-soft)",
                      color: "var(--danger)",
                    },
                    dotClass: "bg-[var(--danger)]",
                  }
                : isDirect
                  ? {
                      label: "Напрямую",
                      style: {
                        backgroundColor: "var(--bg-control-active)",
                        color: "var(--text-primary)",
                      },
                      dotClass: "bg-[var(--text-primary)]",
                    }
                  : {
                      label: "Через прокси",
                      style: {
                        backgroundColor: "var(--success-soft)",
                        color: "var(--success)",
                      },
                      dotClass: "bg-[var(--success)]",
                    };

              return (
                <button
                  key={conn.id}
                  type="button"
                  onClick={() => openRuleModal(conn)}
                  className="w-full text-left grid grid-cols-12 gap-2 items-center px-5 py-2.5 hover:bg-[var(--bg-control)] transition-colors group cursor-pointer"
                >
                  {/* Host + process */}
                  <div className="col-span-4 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[13.5px] font-semibold text-[var(--text-primary)] truncate">
                        {conn.host}
                      </span>
                      {conn.port && (
                        <span className="text-[12px] font-num text-[var(--text-secondary)] shrink-0">
                          :{conn.port}
                        </span>
                      )}
                      {ruleStatus === "whitelist" && (
                        <span
                          style={{
                            backgroundColor: "var(--accent-soft)",
                            color: "var(--accent)",
                          }}
                          className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold"
                          title="В белом списке"
                        >
                          White
                        </span>
                      )}
                      {ruleStatus === "blacklist" && (
                        <span
                          style={{
                            backgroundColor: "var(--danger-soft)",
                            color: "var(--danger)",
                          }}
                          className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold"
                          title="В чёрном списке"
                        >
                          Black
                        </span>
                      )}
                    </div>
                    {conn.process && (
                      <div className="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">
                        {conn.process}
                      </div>
                    )}
                  </div>

                  {/* Network + Inbound */}
                  <div className="col-span-2 flex items-center gap-1.5 min-w-0">
                    <span
                      style={{ backgroundColor: "var(--bg-control)" }}
                      className="px-2 py-0.5 rounded-full text-[10.5px] font-num font-bold uppercase text-[var(--text-secondary)]"
                    >
                      {conn.network || "tcp"}
                    </span>
                    {conn.inboundType && (
                      <span className="text-[11px] text-[var(--text-secondary)] truncate">
                        {conn.inboundType}
                      </span>
                    )}
                  </div>

                  {/* 3-color status */}
                  <div className="col-span-3 min-w-0">
                    <span
                      style={statusMeta.style}
                      className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-semibold max-w-full overflow-hidden"
                    >
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusMeta.dotClass}`} />
                      <span className="truncate">{statusMeta.label}</span>
                    </span>
                  </div>

                  {/* Upload / Download */}
                  <div className="col-span-3 min-w-0 text-right text-[11.5px] font-num font-semibold text-[var(--text-secondary)] truncate">
                    <span className="text-[var(--accent)]">↑</span> {formatBytes(conn.upload)}
                    <span className="mx-1 opacity-40">/</span>
                    <span className="text-[var(--success)]">↓</span> {formatBytes(conn.download)}
                  </div>
                </button>
              );
            })}
            {filteredConnections.length > visibleLimit && (
              <div className="px-4 py-3.5 flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + PAGE_SIZE)}
                  className="pill-control h-[34px] px-4 text-[12.5px] font-semibold cursor-pointer"
                >
                  Показать ещё ({filteredConnections.length - visibleLimit} скрыто)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Rule action modal */}
      <AnimatedModal
        open={selected !== null}
        onClose={() => setSelected(null)}
        maxWidthClass="max-w-md"
      >
        {(requestClose) =>
          selected && (
            <div className="p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-display text-[15.5px] font-semibold text-[var(--text-primary)] truncate">
                    Правило для запроса
                  </h3>
                  <p className="text-[12.5px] text-[var(--text-secondary)] mt-1 truncate">
                    {selected.host}
                    {selected.port ? `:${selected.port}` : ""}
                    {selected.process ? ` · ${selected.process}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={requestClose}
                  aria-label="Закрыть"
                  title="Закрыть"
                  className="pill-control w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
              </div>

              {/* Quick metadata */}
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div
                  style={{
                    backgroundColor: "var(--bg-control)",
                    borderTop: "2px solid var(--border-top)",
                  }}
                  className="rounded-[20px] px-3 py-2.5 min-w-0"
                >
                  <div className="text-[10px] text-[var(--text-secondary)] uppercase font-bold">
                    Сеть
                  </div>
                  <div className="font-semibold text-[var(--text-primary)] uppercase mt-0.5 truncate">
                    {selected.network || "tcp"} · {selected.inboundType || "—"}
                  </div>
                </div>
                <div
                  style={{
                    backgroundColor: "var(--bg-control)",
                    borderTop: "2px solid var(--border-top)",
                  }}
                  className="rounded-[20px] px-3 py-2.5"
                >
                  <div className="text-[10px] text-[var(--text-secondary)] uppercase font-bold">
                    Маршрут
                  </div>
                  <div className="font-semibold text-[var(--text-primary)] truncate mt-0.5">
                    {selected.chains.join(" → ") || "—"}
                  </div>
                </div>
                <div
                  style={{
                    backgroundColor: "var(--bg-control)",
                    borderTop: "2px solid var(--border-top)",
                  }}
                  className="rounded-[20px] px-3 py-2.5"
                >
                  <div className="text-[10px] text-[var(--text-secondary)] uppercase font-bold">
                    Трафик
                  </div>
                  <div className="font-num font-bold text-[var(--text-primary)] truncate mt-0.5">
                    {formatBytes(selected.upload + selected.download)}
                  </div>
                </div>
              </div>

              {/* Editable domain / IP */}
              <div className="space-y-2">
                <label className="block text-[12px] font-semibold text-[var(--text-secondary)] ml-2">
                  Домен или IP-адрес для списка
                </label>
                <input
                  type="text"
                  value={ruleInput}
                  onChange={(e) => setRuleInput(e.target.value)}
                  className="shlak-input w-full h-[42px] px-4 rounded-full text-[13.5px] font-mono"
                  placeholder="example.com"
                />
                {rootSuggestion && rootSuggestion !== selected.host.toLowerCase() && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-0.5 pl-1">
                    <span className="text-[11.5px] text-[var(--text-secondary)]">
                      Быстрый выбор:
                    </span>
                    <button
                      type="button"
                      onClick={() => setRuleInput(selected.host)}
                      style={
                        ruleInput.toLowerCase() === selected.host.toLowerCase()
                          ? { backgroundColor: "var(--accent)", color: "#ffffff" }
                          : {
                              backgroundColor: "var(--bg-control)",
                              color: "var(--text-secondary)",
                            }
                      }
                      className="px-3 py-1 rounded-full text-[11.5px] font-semibold transition-colors cursor-pointer max-w-full truncate"
                    >
                      {selected.host}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRuleInput(`*.${rootSuggestion}`)}
                      style={
                        ruleInput.toLowerCase() === `*.${rootSuggestion}` ||
                        ruleInput.toLowerCase() === rootSuggestion
                          ? { backgroundColor: "var(--accent)", color: "#ffffff" }
                          : {
                              backgroundColor: "var(--bg-control)",
                              color: "var(--text-secondary)",
                            }
                      }
                      className="px-3 py-1 rounded-full text-[11.5px] font-semibold transition-colors cursor-pointer max-w-full truncate"
                    >
                      *.{rootSuggestion}
                    </button>
                  </div>
                )}
              </div>

              {/* Action buttons */}
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => addRule("whitelist", requestClose)}
                  style={{
                    backgroundColor: "var(--success-soft)",
                    borderTop: "2px solid var(--success-border)",
                    color: "var(--success)",
                  }}
                  className="btn-tactile h-[42px] px-3.5 rounded-full text-[13px] font-semibold flex items-center justify-center gap-2 cursor-pointer"
                >
                  <ShieldIcon className="w-4 h-4" />
                  <span>В белый список</span>
                </button>
                <button
                  type="button"
                  onClick={() => addRule("blacklist", requestClose)}
                  style={{
                    backgroundColor: "var(--danger-soft)",
                    borderTop: "2px solid var(--danger-border-top)",
                    color: "var(--danger)",
                  }}
                  className="btn-tactile h-[42px] px-3.5 rounded-full text-[13px] font-semibold flex items-center justify-center gap-2 cursor-pointer"
                >
                  <BanIcon className="w-4 h-4" />
                  <span>В чёрный список</span>
                </button>
              </div>

              {selected.process &&
                (() => {
                  const procName = getProcessBasename(selected.process);
                  const alreadyBypassed = settings.bypassApps.some(
                    (a) => a.trim().toLowerCase() === procName.toLowerCase()
                  );
                  return (
                    <button
                      type="button"
                      disabled={alreadyBypassed}
                      onClick={() => {
                        onUpdateSettings((prev) => ({
                          ...prev,
                          bypassApps: prev.bypassApps.includes(procName)
                            ? prev.bypassApps
                            : [procName, ...prev.bypassApps],
                        }));
                        onShowToast(`Приложение напрямую: ${procName}`, "success");
                        requestClose();
                      }}
                      className="pill-control w-full h-[40px] px-4 text-[13px] font-semibold cursor-pointer truncate"
                    >
                      {alreadyBypassed
                        ? `Приложение «${procName}» уже идёт напрямую`
                        : `Пускать приложение напрямую (${procName})`}
                    </button>
                  );
                })()}

              {getHostRuleStatus(ruleInput) && (
                <div className="flex items-center justify-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
                  <CheckIcon className="w-3.5 h-3.5 text-[var(--success)]" />
                  <span>
                    Уже в{" "}
                    {getHostRuleStatus(ruleInput) === "whitelist"
                      ? "белом списке (напрямую)"
                      : "чёрном списке (блокируется)"}
                  </span>
                </div>
              )}
            </div>
          )
        }
      </AnimatedModal>
    </div>
  );
}
