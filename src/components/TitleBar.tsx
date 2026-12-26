import {
  CloseIcon,
  CompactViewIcon,
  ExpandViewIcon,
  MaximizeIcon,
  MinimizeIcon,
  RestoreIcon,
} from "./Icons";

interface TitleBarProps {
  title: string;
  subtitle?: string;
  minimizeToTray: boolean;
  isMaximized: boolean;
  compactMode: boolean;
  onToggleCompact: () => void;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}

export function TitleBar({
  title,
  subtitle,
  minimizeToTray,
  isMaximized,
  compactMode,
  onToggleCompact,
  onMinimize,
  onToggleMaximize,
  onClose,
}: TitleBarProps) {
  return (
    <header
      data-tauri-drag-region
      // Tauri's drag region already toggles maximize on double-click; handling it here as
      // well made the window maximize and immediately restore. In compact mode the
      // native double-click is suppressed so the mini window cannot be maximized.
      onMouseDown={
        compactMode
          ? (e) => {
              if (e.detail >= 2) e.stopPropagation();
            }
          : undefined
      }
      className={`flex items-center justify-between h-14 shrink-0 select-none ${
        compactMode ? "px-4" : "px-6"
      }`}
    >
      <div
        key={compactMode ? "compact" : title}
        data-tauri-drag-region
        className="flex items-baseline gap-2.5 pointer-events-none animate-value-swap min-w-0"
      >
        <h1 className="font-display text-[15.5px] font-semibold truncate">
          {compactMode ? "Sweek" : title}
        </h1>
        {!compactMode && subtitle && (
          <span className="text-[12.5px] text-[var(--text-secondary)] font-medium truncate">
            {subtitle}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleCompact}
          title={compactMode ? "Полный режим" : "Минималистичный режим"}
          aria-label={compactMode ? "Полный режим" : "Минималистичный режим"}
          className={`w-8 h-8 flex items-center justify-center cursor-pointer ${
            compactMode
              ? "pill-soft-accent"
              : "pill-control text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          }`}
        >
          <span key={compactMode ? "expand" : "compact"} className="animate-icon-pop flex">
            {compactMode ? (
              <ExpandViewIcon className="w-4 h-4" />
            ) : (
              <CompactViewIcon className="w-4 h-4" />
            )}
          </span>
        </button>

        <button
          type="button"
          onClick={onMinimize}
          title="Свернуть"
          aria-label="Свернуть"
          className="pill-control w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <MinimizeIcon className="w-4 h-4" />
        </button>

        {!compactMode && (
          <button
            type="button"
            onClick={onToggleMaximize}
            title={isMaximized ? "Восстановить размер" : "Развернуть"}
            aria-label={isMaximized ? "Восстановить размер" : "Развернуть"}
            className="pill-control w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <span key={isMaximized ? "restore" : "max"} className="animate-icon-pop flex">
              {isMaximized ? (
                <RestoreIcon className="w-3.5 h-3.5" />
              ) : (
                <MaximizeIcon className="w-3.5 h-3.5" />
              )}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={onClose}
          title={minimizeToTray ? "Свернуть в трей" : "Закрыть"}
          aria-label={minimizeToTray ? "Свернуть в трей" : "Закрыть"}
          className="pill-control w-8 h-8 flex items-center justify-center text-[var(--text-secondary)] hover:!bg-[var(--danger-soft)] hover:!text-[var(--danger)] cursor-pointer"
        >
          <CloseIcon className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
