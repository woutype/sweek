import {
  HomeIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  ProxyIcon,
  RequestsIcon,
  SettingsIcon,
  ShieldIcon,
} from "./Icons";
import { ConnectionState, TabId } from "../types";
import { openExternalUrl } from "../utils/tauri";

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
  { id: "rules", label: "Правила", icon: ShieldIcon },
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
  // Height of every item = 44px (h-11) => exact 44x44 circles when collapsed, full pills when expanded.
  return (
    <aside
      style={{
        backgroundColor: "var(--bg-sidebar)",
        contain: "layout style",
      }}
      className={`relative z-20 flex flex-col shrink-0 border-r border-[var(--border-glass)] transition-[width] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] py-3.5 px-3 overflow-hidden ${
        expanded ? "w-[196px]" : "w-[69px]"
      }`}
    >
      {/* Top toggle + springy brand badge */}
      <div className="flex items-center gap-2.5 mb-6 h-11 shrink-0">
        <button
          type="button"
          onClick={onToggleExpand}
          title={expanded ? "Свернуть меню" : "Развернуть меню"}
          className="pill-control w-11 h-11 flex items-center justify-center shrink-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <span key={expanded ? "close" : "open"} className="animate-icon-pop flex">
            {expanded ? (
              <PanelLeftCloseIcon className="w-5 h-5 text-[var(--accent)]" />
            ) : (
              <PanelLeftOpenIcon className="w-5 h-5" />
            )}
          </span>
        </button>

        <div
          className={`flex items-center gap-2.5 shrink-0 transition-opacity duration-200 ${
            expanded ? "opacity-100" : "opacity-0 pointer-events-none"
          }`}
        >
          <button
            type="button"
            onClick={() => void openExternalUrl("https://github.com/woutype/sweek/releases/latest")}
            title="Открыть актуальную версию на GitHub"
            aria-label="Открыть актуальную версию на GitHub"
            className="flex items-center justify-center rounded-[10px] shrink-0 cursor-pointer transition-transform duration-150 hover:scale-105 active:scale-95"
          >
            <img
              src="/icon.png"
              alt="Sweek"
              draggable={false}
              className="brand-spring w-7 h-7 rounded-[10px] shrink-0"
            />
          </button>
          <span className="font-display font-bold text-[15px] whitespace-nowrap">
            Sweek
          </span>
        </div>
      </div>

      {/* Navigation items: each slot is 44px tall + 8px gap = 52px stride */}
      <nav className="relative flex flex-col gap-2 flex-1">
        {/* Sliding pill active indicator */}
        <div
          aria-hidden="true"
          style={{
            transform: `translate3d(0, ${activeIndex * 52}px, 0)`,
            backgroundColor: "var(--accent-soft)",
            borderTop: "2px solid var(--border-accent)",
          }}
          className="pointer-events-none absolute top-0 left-0 right-0 h-11 rounded-full transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform flex items-center"
        />

        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              title={!expanded ? label : undefined}
              className={`group relative z-10 flex items-center h-11 rounded-full transition-[transform,color,background-color] duration-200 cursor-pointer active:scale-[0.96] ${
                active
                  ? "text-[var(--accent)] font-bold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-control)]"
              }`}
            >
              {/* Fixed 44x44 leading icon circle so icon stays dead-center */}
              <span className="w-11 h-11 flex items-center justify-center shrink-0">
                <Icon className="w-[20px] h-[20px] transition-transform duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-hover:scale-110" />
              </span>

              <span
                className={`text-[14px] pr-3 whitespace-nowrap transition-opacity duration-200 ${
                  expanded ? "opacity-100" : "opacity-0 pointer-events-none"
                }`}
              >
                {label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Bottom status pill: exact 44x44 circle when collapsed */}
      <div className="mt-auto pt-3 shrink-0">
        <div
          style={{
            backgroundColor:
              connectionState === "connected"
                ? "var(--success-soft)"
                : connectionState === "connecting"
                  ? "var(--accent-soft)"
                  : "var(--bg-control)",
            borderTop: "2px solid var(--border-top)",
          }}
          className="flex items-center h-11 rounded-full overflow-hidden transition-colors duration-250"
          title={
            connectionState === "connected"
              ? "Подключено"
              : connectionState === "connecting"
                ? "Подключение..."
                : "Отключено"
          }
        >
          <span className="w-11 h-11 flex items-center justify-center shrink-0">
            <span className="relative flex h-2.5 w-2.5">
              {connectionState === "connected" && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--success)] opacity-60" />
              )}
              <span
                className={`relative inline-flex rounded-full h-2.5 w-2.5 transition-colors ${
                  connectionState === "connected"
                    ? "bg-[var(--success)] shadow-[0_0_8px_rgba(76,195,138,0.75)]"
                    : connectionState === "connecting"
                      ? "bg-[var(--accent)] animate-pulse"
                      : "bg-[var(--text-secondary)]/60"
                }`}
              />
            </span>
          </span>

          <span
            className={`text-[12.5px] font-semibold pr-3 whitespace-nowrap transition-opacity duration-200 ${
              expanded ? "opacity-100" : "opacity-0 pointer-events-none"
            } ${
              connectionState === "connected"
                ? "text-[var(--success)]"
                : connectionState === "connecting"
                  ? "text-[var(--accent)]"
                  : "text-[var(--text-secondary)]"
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
