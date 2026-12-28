import { useEffect, useRef, useState } from "react";
import {
  BoltIcon,
  EditIcon,
  MoreIcon,
  PlusIcon,
  SpinnerIcon,
  TrashIcon,
} from "../components/Icons";
import { ProxyItem } from "../types";
import { ProxyModal } from "../components/ProxyModal";
import { protocolLabel } from "../utils/proxyParser";

interface ProxiesProps {
  proxies: ProxyItem[];
  activeProxyId: string | null;
  testingIds: Record<string, boolean>;
  onSelectProxy: (id: string) => void;
  onAddOrUpdateProxies: (items: ProxyItem[], isEdit: boolean) => void;
  onDeleteProxy: (id: string) => void;
  onTestProxy: (proxy: ProxyItem) => void;
  onTestAll: () => void;
}

export function Proxies({
  proxies,
  activeProxyId,
  testingIds,
  onSelectProxy,
  onAddOrUpdateProxies,
  onDeleteProxy,
  onTestProxy,
  onTestAll,
}: ProxiesProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProxy, setEditingProxy] = useState<ProxyItem | null>(null);
  const [modalSession, setModalSession] = useState(0);

  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [menuClosingId, setMenuClosingId] = useState<string | null>(null);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const menuTimerRef = useRef<number | null>(null);
  const deleteTimersRef = useRef<Map<string, number>>(new Map());
  const pendingDeleteIdsRef = useRef<Set<string>>(new Set());
  const onDeleteProxyRef = useRef(onDeleteProxy);
  onDeleteProxyRef.current = onDeleteProxy;

  useEffect(() => {
    return () => {
      if (menuTimerRef.current) window.clearTimeout(menuTimerRef.current);
      for (const t of deleteTimersRef.current.values()) window.clearTimeout(t);
      deleteTimersRef.current.clear();
      if (pendingDeleteIdsRef.current.size > 0) {
        const pendingIds = Array.from(pendingDeleteIdsRef.current);
        pendingDeleteIdsRef.current.clear();
        for (const id of pendingIds) {
          onDeleteProxyRef.current(id);
        }
      }
    };
  }, []);

  const anyTesting = Object.values(testingIds).some(Boolean);

  const openAddModal = () => {
    setEditingProxy(null);
    setModalSession((n) => n + 1);
    setModalOpen(true);
  };

  const closeContextMenu = () => {
    if (!menuOpenId || menuClosingId) return;
    const id = menuOpenId;
    setMenuClosingId(id);
    if (menuTimerRef.current) window.clearTimeout(menuTimerRef.current);
    menuTimerRef.current = window.setTimeout(() => {
      setMenuOpenId(null);
      setMenuClosingId(null);
    }, 135);
  };

  const toggleContextMenu = (id: string) => {
    if (menuOpenId === id && !menuClosingId) {
      closeContextMenu();
    } else {
      if (menuTimerRef.current) window.clearTimeout(menuTimerRef.current);
      setMenuClosingId(null);
      setMenuOpenId(id);
    }
  };

  const handleAnimatedDelete = (id: string) => {
    closeContextMenu();
    if (pendingDeleteIdsRef.current.has(id)) return;
    pendingDeleteIdsRef.current.add(id);
    setDeletingIds((prev) => ({ ...prev, [id]: true }));
    const t = window.setTimeout(() => {
      deleteTimersRef.current.delete(id);
      pendingDeleteIdsRef.current.delete(id);
      onDeleteProxyRef.current(id);
      setDeletingIds((prev) => {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
    }, 175);
    deleteTimersRef.current.set(id, t);
  };

  return (
    <div
      className="flex flex-col gap-4 h-full overflow-y-auto px-6 pb-6 pt-1"
      onClick={closeContextMenu}
    >
      {/* Top action bar */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={openAddModal}
            className="pill-primary h-[40px] flex items-center gap-2 px-5 text-[13.5px] font-semibold cursor-pointer"
          >
            <PlusIcon className="w-4 h-4" />
            Добавить
          </button>

          <button
            type="button"
            disabled={proxies.length === 0 || anyTesting}
            onClick={onTestAll}
            className="pill-control h-[40px] flex items-center gap-2 px-4 text-[13.5px] font-semibold cursor-pointer"
          >
            {anyTesting ? (
              <SpinnerIcon className="w-4 h-4 animate-orbit text-[var(--accent)]" />
            ) : (
              <BoltIcon className="w-4 h-4 text-[var(--accent)]" />
            )}
            Проверить все
          </button>
        </div>

        <span
          style={{
            backgroundColor: "var(--bg-control)",
            borderTop: "2px solid var(--border-top)",
          }}
          className="px-3.5 py-1.5 rounded-full text-[12px] font-num font-semibold text-[var(--text-secondary)]"
        >
          Всего: {proxies.length}
        </span>
      </div>

      {/* Empty state */}
      {proxies.length === 0 ? (
        <button
          type="button"
          onClick={openAddModal}
          className="group glass-card glass-card-interactive animate-card-enter w-full rounded-[34px] p-11 flex flex-col items-center justify-center text-center gap-3 mt-4 cursor-pointer"
        >
          <div
            style={{
              backgroundColor: "var(--bg-control)",
              borderTop: "2px solid var(--border-top-strong)",
            }}
            className="w-16 h-16 rounded-[24px] flex items-center justify-center text-[var(--accent)] mb-1 transition-[transform,background-color,color] duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-hover:-translate-y-1 group-hover:-rotate-6 group-hover:bg-[var(--accent)] group-hover:text-white"
          >
            <PlusIcon className="w-7 h-7" />
          </div>
          <div className="font-display text-[16.5px] font-semibold">Нет добавленных серверов</div>
          <p className="text-[13.5px] text-[var(--text-secondary)] max-w-[420px] leading-relaxed">
            Нажмите сюда, чтобы вставить{" "}
            <span className="font-mono text-[var(--text-primary)]">vless://</span>,{" "}
            <span className="font-mono text-[var(--text-primary)]">ss://</span>,{" "}
            <span className="font-mono text-[var(--text-primary)]">trojan://</span>,{" "}
            <span className="font-mono text-[var(--text-primary)]">ip:port:user:pass</span>{" "}
            или URL подписки — протокол определится сам.
          </p>
        </button>
      ) : (
        <div className="grid grid-cols-2 gap-3.5">
          {proxies.map((proxy, idx) => {
            const isActive = proxy.id === activeProxyId;
            const isTesting = Boolean(testingIds[proxy.id]);
            const isDeleting = Boolean(deletingIds[proxy.id]);

            return (
              <div
                key={proxy.id}
                onClick={() => onSelectProxy(proxy.id)}
                style={{
                  ...(!isDeleting ? { animationDelay: `${Math.min(idx * 55, 320)}ms` } : {}),
                  ...(isActive
                    ? {
                        backgroundColor: "var(--accent-soft)",
                        boxShadow: "inset 0 0 0 1.5px var(--border-accent)",
                        borderTop: "2px solid var(--border-accent)",
                        borderBottom: "2px solid transparent",
                      }
                    : {}),
                }}
                className={`${
                  isDeleting ? "animate-card-exit" : "animate-card-enter"
                } relative rounded-[28px] px-4 py-3.5 transition-[background-color,border-color,transform,opacity,box-shadow] duration-200 cursor-pointer ${
                  menuOpenId === proxy.id ? "z-30" : ""
                } ${
                  isActive ? "" : "glass-card glass-card-interactive"
                }`}
              >
                {/* Row 1: Dot + Name + Clickable Ping */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 transition-[transform,background-color,box-shadow] duration-200 ${
                        isActive
                          ? "bg-[var(--accent)] scale-110 shadow-[0_0_10px_rgba(139,92,246,0.85)]"
                          : "bg-[var(--text-secondary)]/45"
                      }`}
                    />
                    <span className="text-[14.5px] font-bold truncate">{proxy.name}</span>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onTestProxy(proxy);
                    }}
                    title={
                      proxy.lastError
                        ? `Ошибка: ${proxy.lastError} (нажмите для повтора)`
                        : "Проверить прокси и пинг"
                    }
                    style={
                      proxy.lastError
                        ? {
                            backgroundColor: "var(--danger-soft)",
                            color: "var(--danger)",
                          }
                        : proxy.latencyMs != null
                          ? {
                              backgroundColor: "var(--success-soft)",
                              color: "var(--success)",
                            }
                          : {
                              backgroundColor: "var(--bg-control)",
                              borderTop: "2px solid var(--border-top)",
                              color: "var(--text-secondary)",
                            }
                    }
                    className="btn-tactile flex items-center gap-1 px-3 py-1 rounded-full text-[11.5px] font-num font-bold cursor-pointer shrink-0"
                  >
                    {isTesting ? (
                      <SpinnerIcon className="w-3.5 h-3.5 animate-orbit" />
                    ) : (
                      <BoltIcon className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isTesting
                        ? "..."
                        : proxy.lastError
                          ? "Ошибка"
                          : proxy.latencyMs != null
                            ? `${proxy.latencyMs} ms`
                            : "Тест"}
                    </span>
                  </button>
                </div>

                {/* Row 2: Protocol • host:port + Speed + Country + More menu */}
                <div className="flex items-center justify-between gap-2 mt-2.5 pl-5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[12px] font-mono text-[var(--text-secondary)] truncate">
                      {protocolLabel(proxy.protocol)} • {proxy.host}:{proxy.port}
                    </span>
                    {proxy.speedMbps != null && !proxy.lastError && (
                      <span
                        style={{
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent)",
                        }}
                        className="text-[10.5px] font-num font-bold px-2 py-0.5 rounded-full shrink-0 animate-chip-pop"
                      >
                        {proxy.speedMbps.toFixed(1)} МБ/с
                      </span>
                    )}
                    {proxy.udpSupported != null && !proxy.lastError && (
                      <span
                        style={{ backgroundColor: "var(--bg-control)" }}
                        title={
                          proxy.udpSupported
                            ? "Сервер принял UDP ASSOCIATE"
                            : "Сервер отклонил UDP ASSOCIATE: UDP и QUIC через него не пройдут"
                        }
                        className="text-[10.5px] px-2 py-0.5 rounded-full text-[var(--text-secondary)] shrink-0 animate-chip-pop"
                      >
                        {proxy.udpSupported ? "UDP" : "no UDP"}
                      </span>
                    )}
                    {proxy.country && (
                      <span
                        style={{ backgroundColor: "var(--bg-control)" }}
                        className="text-[10.5px] px-2 py-0.5 rounded-full text-[var(--text-secondary)] shrink-0 max-w-[100px] truncate animate-chip-pop"
                      >
                        {proxy.country}
                      </span>
                    )}
                  </div>

                  <div className="relative shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleContextMenu(proxy.id);
                      }}
                      aria-label="Действия"
                      title="Действия"
                      className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-control-active)] active:scale-90 transition-[background-color,color,transform] cursor-pointer"
                    >
                      <MoreIcon className="w-4 h-4" />
                    </button>

                    {menuOpenId === proxy.id && (
                      <div
                        className={`glass-sheet absolute right-0 top-8 z-30 w-36 rounded-[20px] p-1.5 flex flex-col gap-0.5 ${
                          menuClosingId === proxy.id ? "animate-menu-out" : "animate-menu-in"
                        }`}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            closeContextMenu();
                            setEditingProxy(proxy);
                            setModalSession((n) => n + 1);
                            setModalOpen(true);
                          }}
                          className="flex items-center gap-2 px-3 py-2 rounded-full text-[13px] font-semibold hover:bg-[var(--bg-control-active)] active:scale-[0.97] transition-[background-color,transform] cursor-pointer"
                        >
                          <EditIcon className="w-4 h-4 text-[var(--accent)]" />
                          Изменить
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAnimatedDelete(proxy.id)}
                          className="flex items-center gap-2 px-3 py-2 rounded-full text-[13px] font-semibold text-[var(--danger)] hover:bg-[var(--danger-soft)] active:scale-[0.97] transition-[background-color,transform] cursor-pointer"
                        >
                          <TrashIcon className="w-4 h-4" />
                          Удалить
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ProxyModal
        open={modalOpen}
        key={modalSession}
        initial={editingProxy}
        onClose={() => setModalOpen(false)}
        onSave={onAddOrUpdateProxies}
      />
    </div>
  );
}
