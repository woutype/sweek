import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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

interface MenuAnchor {
  top: number;
  right: number;
  width: number;
  height: number;
  openUp: boolean;
}

export function GlassDropdown<T extends string>({
  value,
  options,
  onChange,
}: GlassDropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const portalRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const raf1Ref = useRef<number | null>(null);
  const raf2Ref = useRef<number | null>(null);

  const cancelPendingRafs = useCallback(() => {
    if (raf1Ref.current !== null) {
      window.cancelAnimationFrame(raf1Ref.current);
      raf1Ref.current = null;
    }
    if (raf2Ref.current !== null) {
      window.cancelAnimationFrame(raf2Ref.current);
      raf2Ref.current = null;
    }
  }, []);

  const closeMenu = useCallback(() => {
    cancelPendingRafs();
    setExpanded(false);
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setOpen(false);
      setAnchor(null);
    }, 200);
  }, [cancelPendingRafs]);

  const openMenu = useCallback(() => {
    cancelPendingRafs();
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const estimatedMenuHeight = Math.min(300, options.length * 36 + 52);
    const spaceBelow = window.innerHeight - rect.top;
    const openUp = spaceBelow < estimatedMenuHeight && rect.bottom > spaceBelow;
    setAnchor({
      top: rect.top,
      right: rect.right,
      width: rect.width,
      height: rect.height,
      openUp,
    });
    setOpen(true);
    setExpanded(false);
    raf1Ref.current = window.requestAnimationFrame(() => {
      raf1Ref.current = null;
      raf2Ref.current = window.requestAnimationFrame(() => {
        raf2Ref.current = null;
        setExpanded(true);
      });
    });
  }, [options.length, cancelPendingRafs]);

  useEffect(() => {
    return () => {
      cancelPendingRafs();
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, [cancelPendingRafs]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        (!rootRef.current || !rootRef.current.contains(target)) &&
        (!portalRef.current || !portalRef.current.contains(target))
      ) {
        closeMenu();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
      }
    };
    const handleScrollOrResize = (e: Event) => {
      if (portalRef.current && e.target instanceof Node && portalRef.current.contains(e.target)) {
        return;
      }
      closeMenu();
    };
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener("scroll", handleScrollOrResize, true);
    window.addEventListener("resize", handleScrollOrResize);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener("scroll", handleScrollOrResize, true);
      window.removeEventListener("resize", handleScrollOrResize);
    };
  }, [open, closeMenu]);

  const current = options.find((o) => o.value === value) ?? options[0];

  return (
    <div ref={rootRef} className="custom-select">
      {/* Invisible spacer reserves exact horizontal width so expanding never shifts layout */}
      <div className="custom-select-spacer" aria-hidden="true">
        <span>{current?.label}</span>
        <ChevronDownIcon className="w-3.5 h-3.5 shrink-0" />
      </div>

      {/* Static trigger shell */}
      <div className="custom-select-shell">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => (open && expanded ? closeMenu() : openMenu())}
          className="custom-select-btn"
        >
          <span key={current?.value} className="animate-value-swap">
            {current?.label}
          </span>
          <ChevronDownIcon
            className={`w-3.5 h-3.5 shrink-0 transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
              open && expanded
                ? "rotate-180 text-[var(--text-primary)]"
                : "text-[var(--text-secondary)]"
            }`}
          />
        </button>
      </div>

      {open &&
        anchor &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={portalRef}
            style={{
              position: "fixed",
              top: `${anchor.top}px`,
              right: `${Math.max(8, window.innerWidth - anchor.right)}px`,
              width: `${anchor.width}px`,
              height: `${anchor.height}px`,
              zIndex: 70,
            }}
            className={`custom-select is-portal ${anchor.openUp ? "is-up" : ""} ${
              expanded ? "is-open" : ""
            }`}
          >
            <div className="custom-select-shell">
              {!anchor.openUp && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={closeMenu}
                  className="custom-select-btn"
                >
                  <span>{current?.label}</span>
                  <ChevronDownIcon className="w-3.5 h-3.5 shrink-0 rotate-180 text-[var(--text-primary)] transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]" />
                </button>
              )}

              <div className="custom-select-body">
                <div className="custom-select-menu">
                  {!anchor.openUp && <div className="custom-select-divider" />}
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
                  {anchor.openUp && <div className="custom-select-divider" />}
                </div>
              </div>

              {anchor.openUp && (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={closeMenu}
                  className="custom-select-btn"
                >
                  <span>{current?.label}</span>
                  <ChevronDownIcon className="w-3.5 h-3.5 shrink-0 rotate-180 text-[var(--text-primary)] transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]" />
                </button>
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
