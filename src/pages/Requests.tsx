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
  // Skip IPv4 / IPv6 addresses
  if (!clean || /^[\d.]+$/.test(clean) || clean.includes(":")) {
    return null;
  }
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return null;
  return parts.slice(-2).join(".");
}

/** Rule entries like "*.example.com" / ".example.com" mean the same as "example.com" (suffix match). */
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

  const inFlightRef = useRef(false);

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

  const refreshConnections = useCallback(async () => {
    if (!isConnected) {
      setConnections([]);
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const list = await fetchConnections();
      setConnections(list);
    } catch {
      // Keep last known list if core is momentarily restarting
    } finally {
      inFlightRef.current = false;
    }
  }, [isConnected]);

  useEffect(() => {
    if (!isConnected) {
      setConnections([]);
      return;
    }
    if (!isVisible) return;
    void refreshConnections();
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void refreshConnections();
    }, 1000);
    return () => window.clearInterval(timer);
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
      // Check parent domain match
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
    // Same normalization as the rule lists in Settings (strips scheme, path, port).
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
    <div className="h-full flex flex-col px-6 pb-5 pt-2 gap-3.5 overflow-hidden animate-tab-enter">
      {/* Toolbar */}
      <div className="glass-card rounded-2xl p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск по домену, IP, процессу..."
            className="w-full px-3.5 py-2 pr-8 rounded-xl text-sm bg-black/5 dark:bg-white/[0.06] border border-black/10 dark:border-white/10 text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none focus:border-[var(--border-accent)] transition-colors"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-white transition-colors cursor-pointer"
              title="Очистить поиск"
              aria-label="Очистить поиск"
            >
              <CloseIcon className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <span className="px-2.5 py-1.5 rounded-xl text-xs font-medium bg-black/5 dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 whitespace-nowrap">
            {filteredConnections.length} активн.
          </span>

          <button
            type="button"
            onClick={() => setAutoRefresh((v) => !v)}
            aria-pressed={autoRefresh}
            className={`btn-tactile px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-2 border transition-colors whitespace-nowrap cursor-pointer ${
              autoRefresh
                ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                : "bg-black/5 dark:bg-white/[0.06] border-black/10 dark:border-white/10 text-slate-600 dark:text-slate-300"
            }`}
            title="Автообновление каждую секунду"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                autoRefresh && isConnected
                  ? "bg-emerald-500 animate-pulse"
                  : autoRefresh
                    ? "bg-emerald-500/50"
                    : "bg-slate-400"
              }`}
            />
            Авто
          </button>

          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={!isConnected || loading}
            className="btn-tactile cursor-pointer disabled:cursor-default px-3 py-2 rounded-xl text-xs font-medium bg-black/5 dark:bg-white/[0.06] hover:bg-black/10 dark:hover:bg-white/10 border border-black/10 dark:border-white/10 text-slate-700 dark:text-slate-200 disabled:opacity-40 whitespace-nowrap"
          >
            {loading ? "Обновл..." : "Обновить"}
          </button>

          <button
            type="button"
            onClick={handleCloseAll}
            disabled={!isConnected || connections.length === 0}
            className="btn-tactile cursor-pointer disabled:cursor-default px-3 py-2 rounded-xl text-xs font-medium bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 text-rose-600 dark:text-rose-400 flex items-center gap-1.5 disabled:opacity-40 whitespace-nowrap"
            title="Закрыть все активные соединения"
          >
            <TrashIcon className="w-3.5 h-3.5" />
            Сбросить
          </button>
        </div>
      </div>

      {/* Mode info banner if global */}
      {settings.routingMode === "global" && (
        <div className="glass-card rounded-2xl px-4 py-2.5 border border-amber-500/25 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-between gap-3">
          <span>
            Сейчас выбран режим <strong>Глобальный (Global)</strong>. Белый и чёрный списки применяются только в режиме <strong>По правилам (Rule)</strong>.
          </span>
        </div>
      )}

      {/* Connections list */}
      {!isConnected ? (
        <div className="glass-card rounded-2xl p-10 text-center space-y-2.5 animate-card-enter">
          <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-violet-400 flex items-center justify-center mx-auto">
            <RequestsIcon className="w-6 h-6" />
          </div>
          <p className="text-sm font-semibold text-slate-800 dark:text-white">
            Прокси не подключён
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
            Подключитесь к прокси на главной вкладке, чтобы видеть все проходящие запросы и добавлять домены в белый или чёрный список.
          </p>
        </div>
      ) : filteredConnections.length === 0 ? (
        <div className="glass-card rounded-2xl p-10 text-center space-y-2.5 animate-card-enter">
          <div className="w-12 h-12 rounded-2xl bg-slate-500/10 text-slate-400 flex items-center justify-center mx-auto">
            <RadarIcon className="w-6 h-6" />
          </div>
          <p className="text-sm font-semibold text-slate-800 dark:text-white">
            {search ? "Ничего не найдено" : "Нет активных соединений"}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
            {search
              ? "Попробуйте изменить поисковый запрос."
              : "Откройте любой сайт или приложение — активные соединения появятся здесь автоматически."}
          </p>
        </div>
      ) : (
        <div className="glass-card rounded-2xl overflow-hidden flex-1 min-h-0 flex flex-col animate-card-enter">
          {/* Header row + status legend */}
          <div className="grid grid-cols-12 gap-2 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 border-b border-black/5 dark:border-white/[0.06] shrink-0 items-center">
            <div className="col-span-4">Хост / Домен</div>
            <div className="col-span-2">Сеть</div>
            <div className="col-span-3 flex items-center gap-2">
              <span>Статус</span>
              <span className="inline-flex items-center gap-1.5 normal-case tracking-normal font-normal text-[10px]">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" title="Через прокси" />
                <span className="w-1.5 h-1.5 rounded-full bg-slate-500 dark:bg-white" title="Без прокси (напрямую)" />
                <span className="w-1.5 h-1.5 rounded-full bg-rose-500" title="Заблокирован (чёрный список)" />
              </span>
            </div>
            <div className="col-span-3 text-right">Трафик</div>
          </div>

          <div className="divide-y divide-black/5 dark:divide-white/[0.05] flex-1 min-h-0 overflow-y-auto">
            {filteredConnections.slice(0, visibleLimit).map((conn) => {
              const ruleStatus = getHostRuleStatus(conn.host);
              const chainLower = (conn.chains[0] || "").toLowerCase();
              // The real outbound reported by sing-box wins; lists are only a fallback and
              // only matter in Rule mode (Global mode ignores them).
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
                    pillClass:
                      "bg-rose-500/15 border border-rose-500/30 text-rose-600 dark:text-rose-400",
                    dotClass: "bg-rose-500",
                  }
                : isDirect
                  ? {
                      label: "Напрямую",
                      pillClass:
                        "bg-white/85 dark:bg-white/15 border border-slate-300/80 dark:border-white/25 text-slate-800 dark:text-white",
                      dotClass: "bg-slate-600 dark:bg-white",
                    }
                  : {
                      label: "Через прокси",
                      pillClass:
                        "bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400",
                      dotClass: "bg-emerald-500",
                    };

              return (
                <button
                  key={conn.id}
                  type="button"
                  onClick={() => openRuleModal(conn)}
                  className="w-full text-left grid grid-cols-12 gap-2 items-center px-4 py-2.5 hover:bg-black/[0.03] dark:hover:bg-white/[0.05] transition-colors group cursor-pointer"
                >
                  {/* Host + process */}
                  <div className="col-span-4 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate">
                        {conn.host}
                      </span>
                      {conn.port && (
                        <span className="text-xs text-slate-400 dark:text-slate-500 shrink-0">
                          :{conn.port}
                        </span>
                      )}
                      {ruleStatus === "whitelist" && (
                        <span
                          className="shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-white/80 dark:bg-white/15 border border-black/10 dark:border-white/25 text-slate-700 dark:text-white"
                          title="В белом списке"
                        >
                          White
                        </span>
                      )}
                      {ruleStatus === "blacklist" && (
                        <span
                          className="shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400"
                          title="В чёрном списке"
                        >
                          Black
                        </span>
                      )}
                    </div>
                    {conn.process && (
                      <div className="text-[11px] text-slate-400 dark:text-slate-500 truncate mt-0.5">
                        {conn.process}
                      </div>
                    )}
                  </div>

                  {/* Network + Inbound */}
                  <div className="col-span-2 flex items-center gap-1.5 min-w-0">
                    <span className="px-1.5 py-0.5 rounded-md text-[11px] font-medium uppercase bg-black/5 dark:bg-white/[0.07] text-slate-600 dark:text-slate-300">
                      {conn.network || "tcp"}
                    </span>
                    {conn.inboundType && (
                      <span className="text-[11px] text-slate-400 dark:text-slate-500 truncate">
                        {conn.inboundType}
                      </span>
                    )}
                  </div>

                  {/* 3-color status */}
                  <div className="col-span-3 min-w-0">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${statusMeta.pillClass}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusMeta.dotClass}`} />
                      <span>{statusMeta.label}</span>
                    </span>
                  </div>

                  {/* Upload / Download */}
                  <div className="col-span-3 text-right text-[11px] font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    <span className="text-sky-500">↑</span> {formatBytes(conn.upload)}
                    <span className="mx-1 text-slate-300 dark:text-slate-600">/</span>
                    <span className="text-emerald-500">↓</span> {formatBytes(conn.download)}
                  </div>
                </button>
              );
            })}
            {filteredConnections.length > visibleLimit && (
              <div className="px-4 py-3 flex items-center justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleLimit((v) => v + PAGE_SIZE)}
                  className="btn-tactile px-4 py-1.5 rounded-xl text-xs font-medium bg-black/5 dark:bg-white/[0.06] hover:bg-black/10 dark:hover:bg-white/10 border border-black/10 dark:border-white/10 text-slate-600 dark:text-slate-300 cursor-pointer"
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
            <div className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white truncate">
                    Правило для запроса
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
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
                  className="p-1.5 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
              </div>

              {/* Quick metadata */}
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-xl bg-black/[0.04] dark:bg-white/[0.05] px-3 py-2">
                  <div className="text-[10px] text-slate-400 uppercase">Сеть</div>
                  <div className="font-medium text-slate-700 dark:text-slate-200 uppercase mt-0.5">
                    {selected.network || "tcp"} · {selected.inboundType || "—"}
                  </div>
                </div>
                <div className="rounded-xl bg-black/[0.04] dark:bg-white/[0.05] px-3 py-2">
                  <div className="text-[10px] text-slate-400 uppercase">Маршрут</div>
                  <div className="font-medium text-slate-700 dark:text-slate-200 truncate mt-0.5">
                    {selected.chains.join(" → ") || "—"}
                  </div>
                </div>
                <div className="rounded-xl bg-black/[0.04] dark:bg-white/[0.05] px-3 py-2">
                  <div className="text-[10px] text-slate-400 uppercase">Трафик</div>
                  <div className="font-medium text-slate-700 dark:text-slate-200 truncate mt-0.5">
                    {formatBytes(selected.upload + selected.download)}
                  </div>
                </div>
              </div>

              {/* Editable domain / IP */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Домен или IP-адрес для списка
                </label>
                <input
                  type="text"
                  value={ruleInput}
                  onChange={(e) => setRuleInput(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl text-sm bg-black/5 dark:bg-white/[0.06] border border-black/10 dark:border-white/10 text-slate-900 dark:text-white focus:outline-none focus:border-[var(--border-accent)] transition-colors"
                  placeholder="example.com"
                />
                {rootSuggestion && rootSuggestion !== selected.host.toLowerCase() && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                    <span className="text-[11px] text-slate-400">Быстрый выбор:</span>
                    <button
                      type="button"
                      onClick={() => setRuleInput(selected.host)}
                      className={`px-2 py-0.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                        ruleInput.toLowerCase() === selected.host.toLowerCase()
                          ? "bg-[var(--accent)] text-white"
                          : "bg-black/5 dark:bg-white/[0.07] text-slate-600 dark:text-slate-300 hover:bg-black/10 dark:hover:bg-white/15"
                      }`}
                    >
                      {selected.host}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRuleInput(rootSuggestion)}
                      className={`px-2 py-0.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer ${
                        ruleInput.toLowerCase() === rootSuggestion
                          ? "bg-[var(--accent)] text-white"
                          : "bg-black/5 dark:bg-white/[0.07] text-slate-600 dark:text-slate-300 hover:bg-black/10 dark:hover:bg-white/15"
                      }`}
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
                  className="btn-tactile px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center gap-2 cursor-pointer"
                >
                  <ShieldIcon className="w-4 h-4" />
                  <span>В белый список</span>
                </button>
                <button
                  type="button"
                  onClick={() => addRule("blacklist", requestClose)}
                  className="btn-tactile px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-600 dark:text-rose-400 flex items-center justify-center gap-2 cursor-pointer"
                >
                  <BanIcon className="w-4 h-4" />
                  <span>В чёрный список</span>
                </button>
              </div>

              {selected.process && (() => {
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
                    className="btn-tactile w-full px-3.5 py-2 rounded-xl text-xs font-semibold bg-black/5 dark:bg-white/[0.06] hover:bg-black/10 dark:hover:bg-white/10 border border-black/10 dark:border-white/10 text-slate-700 dark:text-slate-200 disabled:opacity-50 cursor-pointer truncate"
                  >
                    {alreadyBypassed
                      ? `Приложение «${procName}» уже идёт напрямую`
                      : `Пускать приложение напрямую (${procName})`}
                  </button>
                );
              })()}

              {getHostRuleStatus(ruleInput) && (
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <CheckIcon className="w-3.5 h-3.5 text-emerald-500" />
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
