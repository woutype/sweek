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
  // New key per opening: fresh form state every time, while the closing modal keeps
  // its key so the exit animation can finish.
  const [modalSession, setModalSession] = useState(0);

  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  const [menuClosingId, setMenuClosingId] = useState<string | null>(null);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const menuTimerRef = useRef<number | null>(null);
  const deleteTimersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      if (menuTimerRef.current) window.clearTimeout(menuTimerRef.current);
      for (const t of deleteTimersRef.current) window.clearTimeout(t);
      deleteTimersRef.current = [];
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
    setDeletingIds((prev) => ({ ...prev, [id]: true }));
    const t = window.setTimeout(() => {
      onDeleteProxy(id);
      setDeletingIds((prev) => {
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
    }, 175);
    deleteTimersRef.current.push(t);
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
            className="btn-tactile flex items-center gap-2 px-5 py-2.5 rounded-full text-[13px] font-semibold bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white shadow-lg shadow-violet-600/25 cursor-pointer"
          >
            <PlusIcon className="w-4 h-4" />
            Добавить
          </button>

          <button
            type="button"
            disabled={proxies.length === 0 || anyTesting}
            onClick={onTestAll}
            className="btn-tactile flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-semibold glass-card glass-card-interactive disabled:opacity-45 cursor-pointer"
          >
            {anyTesting ? (
              <SpinnerIcon className="w-4 h-4 animate-orbit text-violet-400" />
            ) : (
              <BoltIcon className="w-4 h-4 text-violet-400" />
            )}
            Проверить все
          </button>
        </div>

        <span className="text-[12px] font-mono text-[var(--text-secondary)]">
          Всего: {proxies.length}
        </span>
      </div>

      {/* Empty state: entire big card is clickable + fully circular ('rounded-full') '+' button */}
      {proxies.length === 0 ? (
        <button
          type="button"
          onClick={openAddModal}
          className="group glass-card glass-card-interactive animate-card-enter w-full rounded-[28px] p-11 flex flex-col items-center justify-center text-center gap-3 mt-4 cursor-pointer"
        >
          <div className="w-16 h-16 rounded-full bg-[var(--accent-soft)] border border-[var(--border-accent)] flex items-center justify-center text-violet-400 mb-1 shadow-[0_0_24px_rgba(139,92,246,0.18)] transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-110 group-hover:rotate-90 group-hover:bg-[var(--accent)] group-hover:text-white">
            <PlusIcon className="w-7 h-7" />
          </div>
          <div className="text-[16px] font-bold">Нет добавленных прокси</div>
          <p className="text-[13px] text-[var(--text-secondary)] max-w-[380px]">
            Нажмите сюда, чтобы добавить SOCKS5 вручную или вставить строку формата{" "}
            <span className="font-mono text-[var(--text-primary)]">ip:port:user:pass</span>{" "}
            либо{" "}
            <span className="font-mono text-[var(--text-primary)]">socks5://...</span>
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
                style={!isDeleting ? { animationDelay: `${Math.min(idx * 40, 240)}ms` } : undefined}
                className={`${
                  isDeleting ? "animate-card-exit" : "animate-card-enter"
                } relative rounded-[24px] px-4 py-3.5 transition-all cursor-pointer border ${
                  isActive
                    ? "bg-[var(--accent-soft)] border-[var(--border-accent)] shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_10px_28px_rgba(139,92,246,0.16)]"
                    : "glass-card glass-card-interactive"
                }`}
              >
                {/* Row 1: Dot + Name + Clickable Ping */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 transition-all duration-200 ${
                        isActive
                          ? "bg-violet-400 scale-110 shadow-[0_0_10px_rgba(167,139,250,0.85)]"
                          : "bg-zinc-600"
                      }`}
                    />
                    <span className="text-[14px] font-bold truncate">{proxy.name}</span>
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
                    className={`btn-tactile flex items-center gap-1 px-2.5 py-1 rounded-full text-[11.5px] font-mono border cursor-pointer shrink-0 ${
                      proxy.lastError
                        ? "bg-red-500/15 border-red-500/30 text-red-400"
                        : proxy.latencyMs != null
                          ? "bg-emerald-500/15 border-emerald-500/25 text-emerald-400"
                          : "bg-white/[0.06] border-[var(--border-glass)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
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
                <div className="flex items-center justify-between gap-2 mt-2 pl-5">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[12px] font-mono text-[var(--text-secondary)] truncate">
                      SOCKS5 • {proxy.host}:{proxy.port}
                    </span>
                    {proxy.speedMbps != null && !proxy.lastError && (
                      <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-violet-300 shrink-0 animate-chip-pop">
                        {proxy.speedMbps.toFixed(1)} МБ/с
                      </span>
                    )}
                    {proxy.country && (
                      <span className="text-[10.5px] px-2 py-0.5 rounded-full bg-white/[0.06] text-[var(--text-secondary)] shrink-0 animate-chip-pop">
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
                      className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-90 transition-all cursor-pointer"
                    >
                      <MoreIcon className="w-4 h-4" />
                    </button>

                    {menuOpenId === proxy.id && (
                      <div
                        className={`glass-sheet absolute right-0 top-8 z-30 w-36 rounded-2xl p-1.5 shadow-xl flex flex-col gap-0.5 ${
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
                          className="flex items-center gap-2 px-3 py-2 rounded-xl text-[12.5px] font-medium hover:bg-white/10 active:scale-[0.97] transition-all cursor-pointer"
                        >
                          <EditIcon className="w-4 h-4 text-violet-400" />
                          Изменить
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAnimatedDelete(proxy.id)}
                          className="flex items-center gap-2 px-3 py-2 rounded-xl text-[12.5px] font-medium text-red-400 hover:bg-red-500/15 active:scale-[0.97] transition-all cursor-pointer"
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
