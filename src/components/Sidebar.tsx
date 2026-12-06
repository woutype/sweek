import { HomeIcon, MenuIcon, ProxyIcon, RequestsIcon, SettingsIcon } from "./Icons";
import { ConnectionState, TabId } from "../types";

interface SidebarProps {
  activeTab: TabId;
  onSelectTab: (tab: TabId) => void;
  expanded: boolean;
  onToggleExpand: () => void;
  connectionState: ConnectionState;
}

const NAV_ITEMS: { id: TabId; label: string; icon: typeof HomeIcon }[] = [
  { id: "dashboard", label: "Главная", icon: HomeIcon },
  { id: "proxies", label: "Прокси", icon: ProxyIcon },
  { id: "requests", label: "Запросы", icon: RequestsIcon },
  { id: "settings", label: "Настройки", icon: SettingsIcon },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  expanded,
  onToggleExpand,
  connectionState,
}: SidebarProps) {
  const activeIndex = Math.max(
    0,
    NAV_ITEMS.findIndex((item) => item.id === activeTab)
  );

  // Collapsed width = 69px (- 1px right border = 68px), px-3 = 24px => exact 44px inner width.
  // Height of every item = 44px (h-11) => exact 44x44 (1:1) rounded squares with dead-centered icons!
  return (
    <aside
      style={{
        background: "var(--bg-sidebar)",
        contain: "layout style",
      }}
      className={`relative z-20 flex flex-col shrink-0 border-r border-[var(--border-glass)] transition-[width] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-[width] py-3.5 px-3 overflow-hidden ${
        expanded ? "w-48" : "w-[69px]"
      }`}
    >
      {/* Top toggle (exact 44x44 square) + clean brand icon */}
      <div className="flex items-center gap-2.5 mb-6 h-11 shrink-0">
        <button
          type="button"
          onClick={onToggleExpand}
          title={expanded ? "Свернуть меню" : "Развернуть меню"}
          className="w-11 h-11 rounded-[14px] flex items-center justify-center shrink-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-90 transition-all duration-150 cursor-pointer"
        >
          <MenuIcon
            className={`w-5 h-5 transition-transform duration-250 ease-out ${
              expanded ? "rotate-90 text-violet-400" : ""
            }`}
          />
        </button>

        <div
          className={`flex items-center gap-2.5 shrink-0 transition-opacity duration-200 ${
            expanded ? "opacity-100" : "opacity-0 pointer-events-none"
          }`}
        >
          <img
            src="/icon.png"
            alt="Sweek"
            draggable={false}
            className="w-7 h-7 rounded-lg shrink-0"
          />
          <span className="font-bold text-[15.5px] tracking-tight whitespace-nowrap">
            Sweek
          </span>
        </div>
      </div>

      {/* Navigation items: each slot is 44px tall + 8px gap = 52px stride */}
      <nav className="relative flex flex-col gap-2 flex-1">
        {/* Sliding active indicator: exact 44x44 square when collapsed, full pill when expanded */}
        <div
          aria-hidden="true"
          style={{
            transform: `translate3d(0, ${activeIndex * 52}px, 0)`,
          }}
          className="pointer-events-none absolute top-0 left-0 right-0 h-11 rounded-[14px] bg-[var(--accent-soft)] border border-[var(--border-accent)] transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform flex items-center"
        >
          <span className="w-1 h-4 rounded-r-full bg-violet-400" />
        </div>

        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              title={!expanded ? label : undefined}
              className={`group relative z-10 flex items-center h-11 rounded-[14px] transition-colors duration-150 cursor-pointer ${
                active
                  ? "text-[var(--accent)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/[0.05]"
              }`}
            >
              {/* Fixed 44x44 leading icon square so icon stays dead-center */}
              <span className="w-11 h-11 flex items-center justify-center shrink-0">
                <Icon className="w-[21px] h-[21px] transition-transform duration-150 group-hover:scale-105" />
              </span>

              <span
                className={`text-[13.5px] pr-3 whitespace-nowrap transition-opacity duration-200 ${
                  expanded ? "opacity-100" : "opacity-0 pointer-events-none"
                }`}
              >
                {label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Bottom status indicator: exact 44x44 square when collapsed */}
      <div className="mt-auto pt-3 shrink-0">
        <div
          className="flex items-center h-11 rounded-[14px] bg-white/[0.035] border border-[var(--border-glass)] overflow-hidden"
          title={
            connectionState === "connected"
              ? "Подключено"
              : connectionState === "connecting"
                ? "Подключение..."
                : "Отключено"
          }
        >
          <span className="w-[42px] h-[42px] flex items-center justify-center shrink-0">
            <span className="relative flex h-2.5 w-2.5">
              {connectionState === "connected" && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60" />
              )}
              <span
                className={`relative inline-flex rounded-full h-2.5 w-2.5 transition-colors ${
                  connectionState === "connected"
                    ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]"
                    : connectionState === "connecting"
                      ? "bg-violet-400 animate-pulse"
                      : "bg-zinc-500"
                }`}
              />
            </span>
          </span>

          <span
            className={`text-[12px] font-medium text-[var(--text-secondary)] pr-3 whitespace-nowrap transition-opacity duration-200 ${
              expanded ? "opacity-100" : "opacity-0 pointer-events-none"
            }`}
          >
            {connectionState === "connected"
              ? "Защищено"
              : connectionState === "connecting"
                ? "Запуск..."
                : "Отключено"}
          </span>
        </div>
      </div>
    </aside>
  );
}
