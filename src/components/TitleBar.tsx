import { CloseIcon, MaximizeIcon, MinimizeIcon, RestoreIcon } from "./Icons";

interface TitleBarProps {
  title: string;
  subtitle?: string;
  minimizeToTray: boolean;
  isMaximized: boolean;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}

export function TitleBar({
  title,
  subtitle,
  minimizeToTray,
  isMaximized,
  onMinimize,
  onToggleMaximize,
  onClose,
}: TitleBarProps) {
  return (
    <header
      data-tauri-drag-region
      onDoubleClick={onToggleMaximize}
      className="flex items-center justify-between h-13 px-6 shrink-0 select-none"
    >
      <div
        key={title}
        data-tauri-drag-region
        className="flex items-baseline gap-2.5 pointer-events-none animate-value-swap"
      >
        <h1 className="text-[16px] font-bold tracking-tight">{title}</h1>
        {subtitle && (
          <span className="text-[12px] text-[var(--text-secondary)] font-medium">
            {subtitle}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onMinimize}
          title="Свернуть"
          className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-88 transition-all duration-150 cursor-pointer"
        >
          <MinimizeIcon className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onToggleMaximize}
          title={isMaximized ? "Восстановить размер" : "Развернуть"}
          className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-88 transition-all duration-150 cursor-pointer"
        >
          <span key={isMaximized ? "restore" : "max"} className="animate-icon-pop flex">
            {isMaximized ? (
              <RestoreIcon className="w-3.5 h-3.5" />
            ) : (
              <MaximizeIcon className="w-3.5 h-3.5" />
            )}
          </span>
        </button>
        <button
          type="button"
          onClick={onClose}
          title={minimizeToTray ? "Свернуть в трей" : "Закрыть"}
          className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-white hover:bg-red-500/85 active:scale-88 transition-all duration-150 cursor-pointer"
        >
          <CloseIcon className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
