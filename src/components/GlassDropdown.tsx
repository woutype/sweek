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
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = useCallback(() => {
    setOpen(false);
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [open, closeMenu]);

  const current = options.find((o) => o.value === value) ?? options[0];

  return (
    <div ref={rootRef} className={`custom-select ${open ? "is-open" : ""}`}>
      {/* Invisible spacer reserves exact horizontal width so expanding never shifts layout */}
      <div className="custom-select-spacer" aria-hidden="true">
        <span>{current?.label}</span>
        <ChevronDownIcon className="w-3.5 h-3.5 shrink-0" />
      </div>

      {/* Unified morphing pill shell that expands downward smoothly */}
      <div className="custom-select-shell">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="custom-select-btn"
        >
          <span key={current?.value} className="animate-value-swap">
            {current?.label}
          </span>
          <ChevronDownIcon
            className={`w-3.5 h-3.5 shrink-0 transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              open ? "rotate-180 text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
            }`}
          />
        </button>

        <div className="custom-select-body">
          <div className="custom-select-menu">
            <div className="custom-select-divider" />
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
                  className={`custom-select-option ${selected ? "is-selected" : ""}`}
                >
                  <span>{opt.label}</span>
                  {selected && (
                    <CheckIcon className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 animate-icon-pop" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
