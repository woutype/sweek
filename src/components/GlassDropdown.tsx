import { useCallback, useEffect, useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon } from "./Icons";

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
}

interface GlassDropdownProps<T extends string> {
  value: T;
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
}

export function GlassDropdown<T extends string>({
  value,
  options,
  onChange,
}: GlassDropdownProps<T>) {
  const [rendered, setRendered] = useState(false);
  const [closing, setClosing] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);

  const closeMenu = useCallback(() => {
    if (!rendered || closing) return;
    setClosing(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 140);
  }, [rendered, closing]);

  const toggleMenu = () => {
    if (rendered && !closing) {
      closeMenu();
    } else {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      setClosing(false);
      setRendered(true);
    }
  };

  useEffect(() => {
    if (!rendered || closing) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    window.addEventListener("mousedown", handleOutside);
    return () => window.removeEventListener("mousedown", handleOutside);
  }, [rendered, closing, closeMenu]);

  const current = options.find((o) => o.value === value) ?? options[0];
  const isOpenVisual = rendered && !closing;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={toggleMenu}
        className={`btn-tactile flex items-center gap-2 px-3.5 py-1.5 rounded-full text-[12.5px] font-medium border cursor-pointer whitespace-nowrap ${
          isOpenVisual
            ? "bg-[var(--accent-soft)] border-[var(--border-accent)] text-[var(--text-primary)]"
            : "bg-white/[0.06] border-[var(--border-glass)] hover:bg-white/[0.1] text-[var(--text-primary)]"
        }`}
      >
        <span key={current?.value} className="animate-value-swap">
          {current?.label}
        </span>
        <ChevronDownIcon
          className={`w-3.5 h-3.5 text-[var(--text-secondary)] transition-transform duration-200 ${
            isOpenVisual ? "rotate-180 text-violet-400" : ""
          }`}
        />
      </button>

      {rendered && (
        <div
          className={`glass-sheet absolute right-0 top-10 z-50 min-w-[180px] rounded-2xl p-1.5 shadow-2xl flex flex-col gap-0.5 ${
            closing ? "animate-menu-out" : "animate-menu-in"
          }`}
        >
          {options.map((opt) => {
            const selected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value);
                  closeMenu();
                }}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-[12.5px] font-medium transition-all active:scale-[0.98] cursor-pointer whitespace-nowrap ${
                  selected
                    ? "bg-[var(--accent-soft)] text-violet-300"
                    : "text-[var(--text-primary)] hover:bg-white/[0.08]"
                }`}
              >
                <span>{opt.label}</span>
                {selected && (
                  <CheckIcon className="w-3.5 h-3.5 text-violet-400 shrink-0 animate-icon-pop" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
