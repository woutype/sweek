import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CloseIcon } from "./Icons";
import { DEFAULT_SETTINGS, HudPosition } from "../types";
import { hideHudPreview, showHudNotification } from "../utils/tauri";

export const HUD_POSITIONS: {
  id: HudPosition;
  arrow: string;
  label: string;
  slideHint: string;
}[] = [
  { id: "top-left", arrow: "↖", label: "Слева", slideHint: "Вылет слева" },
  { id: "top-center", arrow: "↑", label: "Центр", slideHint: "Вылет сверху" },
  { id: "top-right", arrow: "↗", label: "Справа", slideHint: "Вылет справа" },
  { id: "bottom-left", arrow: "↙", label: "Слева", slideHint: "Вылет слева" },
  { id: "bottom-center", arrow: "↓", label: "Центр", slideHint: "Вылет снизу" },
  { id: "bottom-right", arrow: "↘", label: "Справа", slideHint: "Вылет справа" },
];

interface PillSliderProps {
  label: string;
  valueText: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (next: number) => void;
}

function PillSlider({
  label,
  valueText,
  value,
  min,
  max,
  step,
  onChange,
}: PillSliderProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));

  const updateFromClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const raw = min + ratio * (max - min);
    const snapped = Math.round((raw - min) / step) * step + min;
    const clamped = Math.max(min, Math.min(max, snapped));
    if (clamped !== value) {
      onChange(clamped);
    }
  };

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        updateFromClientX(e.clientX);
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        updateFromClientX(e.clientX);
      }}
      onPointerUp={(e) => {
        if (dragging) {
          setDragging(false);
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      }}
      onPointerCancel={() => setDragging(false)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
          e.preventDefault();
          onChange(Math.max(min, value - step));
        } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
          e.preventDefault();
          onChange(Math.min(max, value + step));
        }
      }}
      className="group flex flex-col gap-2 py-1 select-none cursor-ew-resize"
    >
      {/* Clean header row: label left, pill badge right */}
      <div className="flex items-center justify-between gap-2 pointer-events-none">
        <span className="text-[12.5px] font-semibold text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] transition-colors truncate">
          {label}
        </span>
        <span
          style={{
            backgroundColor: "var(--bg-card)",
            borderTop: "2px solid var(--border-top)",
          }}
          className="px-2.5 py-0.5 rounded-full text-[11.5px] font-num font-bold text-[var(--text-primary)] shrink-0"
        >
          {valueText}
        </span>
      </div>

      {/* Material 3 Expressive-style track with sleek vertical pill handle (clear affordance, no generic circle) */}
      <div
        ref={trackRef}
        className="relative h-[22px] w-full flex items-center"
      >
        {/* Background track */}
        <div
          style={{
            backgroundColor: "var(--bg-shell)",
            borderTop: "1.5px solid var(--border-top)",
          }}
          className="relative h-[8px] w-full rounded-full overflow-hidden"
        >
          {/* Active violet fill */}
          <div
            aria-hidden="true"
            style={{
              backgroundColor: "var(--accent)",
              transform: `scaleX(${pct / 100})`,
              transition: dragging ? "none" : "transform 140ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
            className="pointer-events-none absolute inset-0 origin-left rounded-full"
          />
        </div>

        {/* Sleek horizontal rounded pill handle (100% GPU transform positioning) */}
        <div
          aria-hidden="true"
          style={{
            transform: `translate3d(${pct}%, 0, 0)`,
            transition: dragging ? "none" : "transform 140ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
          className="pointer-events-none absolute inset-y-0 left-[11px] right-[11px]"
        >
          <div
            style={{
              backgroundColor: "var(--text-primary)",
              boxShadow: dragging
                ? "0 0 0 3px var(--bg-control), 0 0 12px rgba(139, 92, 246, 0.7)"
                : "0 0 0 3px var(--bg-control), 0 2px 6px rgba(0, 0, 0, 0.38)",
              transition: "transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1)",
            }}
            className={`absolute top-1/2 -left-[11px] -translate-y-1/2 w-[22px] h-[12px] rounded-full ${
              dragging ? "scale-x-110 scale-y-95" : "group-hover:scale-105"
            }`}
          />
        </div>
      </div>
    </div>
  );
}

interface HudConfigModalProps {
  open: boolean;
  originRect: DOMRect | null;
  position: HudPosition;
  animMs: number;
  stayMs: number;
  onChangePosition: (pos: HudPosition) => void;
  onChangeTiming: (patch: { hudAnimMs?: number; hudStayMs?: number }) => void;
  onClose: () => void;
}

export function HudConfigModal({
  open,
  originRect,
  position,
  animMs,
  stayMs,
  onChangePosition,
  onChangeTiming,
  onClose,
}: HudConfigModalProps) {
  const [rendered, setRendered] = useState(open);
  const [phase, setPhase] = useState<"from" | "open" | "closing">("from");
  const [hoveredPos, setHoveredPos] = useState<HudPosition | null>(null);
  const [collapsedTransform, setCollapsedTransform] = useState("scale(0.88)");
  const cardRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const resolvedTheme = (): "dark" | "light" =>
    document.documentElement.classList.contains("light") ? "light" : "dark";

  const computeOriginTransform = useCallback(() => {
    const card = cardRef.current;
    if (!card || !originRect) return "scale(0.88)";
    const targetW = card.offsetWidth;
    const targetH = card.offsetHeight;
    if (!targetW || !targetH) return "scale(0.88)";
    const parentRect = card.parentElement?.getBoundingClientRect();
    const targetCx = parentRect ? parentRect.left + parentRect.width / 2 : window.innerWidth / 2;
    const targetCy = parentRect ? parentRect.top + parentRect.height / 2 : window.innerHeight / 2;
    const originCx = originRect.left + originRect.width / 2;
    const originCy = originRect.top + originRect.height / 2;
    const dx = originCx - targetCx;
    const dy = originCy - targetCy;
    const sx = Math.max(0.18, Math.min(1, originRect.width / targetW));
    const sy = Math.max(0.08, Math.min(1, originRect.height / targetH));
    return `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
  }, [originRect]);

  // Only a hover preview may be dismissed: an unconditional hide would also kill a real
  // connect/disconnect notification (e.g. when leaving the Settings tab).
  const previewShownRef = useRef(false);
  const dropPreview = useCallback(() => {
    if (!previewShownRef.current) return;
    previewShownRef.current = false;
    void hideHudPreview();
  }, []);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
      dropPreview();
    };
  }, [dropPreview]);

  useEffect(() => {
    if (open) {
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      if (!renderedRef.current && typeof document !== "undefined") {
        previousFocusRef.current = document.activeElement as HTMLElement | null;
      }
      setRendered(true);
      setPhase("from");
    } else if (renderedRef.current) {
      setPhase((prev) => (prev === "closing" ? prev : "closing"));
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        setRendered(false);
        setHoveredPos(null);
      }, 270);
    }
  }, [open]);

  useEffect(() => {
    if (open && rendered) {
      const raf = window.requestAnimationFrame(() => {
        if (cardRef.current && !cardRef.current.contains(document.activeElement)) {
          cardRef.current.focus({ preventScroll: true });
        }
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (!rendered && previousFocusRef.current) {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev.isConnected) {
        prev.focus({ preventScroll: true });
      }
    }
  }, [open, rendered]);

  // Measure modal center before first paint, start collapsed on the button, then morph open
  useLayoutEffect(() => {
    if (!rendered || !open) return;
    const t = computeOriginTransform();
    setCollapsedTransform(t);
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setPhase("open");
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [rendered, open, computeOriginTransform]);

  const requestClose = useCallback(() => {
    if (phase === "closing") return;
    setHoveredPos(null);
    dropPreview();
    setCollapsedTransform(computeOriginTransform());
    setPhase("closing");
    if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setRendered(false);
      onClose();
    }, 270);
  }, [phase, computeOriginTransform, onClose, dropPreview]);

  useEffect(() => {
    if (!rendered || phase === "closing") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
        return;
      }
      if (e.key === "Tab" && cardRef.current) {
        const focusables = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length === 0) {
          e.preventDefault();
          cardRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !cardRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !cardRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rendered, phase, requestClose]);

  if (!rendered) return null;

  const isExpanded = phase === "open";
  const previewPos = hoveredPos ?? position;
  const isDefaultTiming =
    animMs === DEFAULT_SETTINGS.hudAnimMs && stayMs === DEFAULT_SETTINGS.hudStayMs;

  const handleHoverPos = (pos: HudPosition) => {
    setHoveredPos(pos);
    previewShownRef.current = true;
    void showHudNotification({
      connected: true,
      title: "Подключён",
      country: "Poland",
      latencyMs: 23,
      speedMbps: 12.4,
      position: pos,
      preview: true,
      theme: resolvedTheme(),
      animMs,
      stayMs,
    });
  };

  const handleLeaveGrid = () => {
    setHoveredPos(null);
    dropPreview();
  };

  const handleTest = () => {
    setHoveredPos(null);
    // The test notification auto-hides on its own.
    previewShownRef.current = false;
    void showHudNotification({
      connected: true,
      title: "Подключён",
      country: "Poland",
      latencyMs: 23,
      speedMbps: 12.4,
      position,
      preview: false,
      theme: resolvedTheme(),
      animMs,
      stayMs,
    });
  };

  return (
    <div
      style={{
        backgroundColor: "var(--bg-overlay)",
        opacity: isExpanded ? 1 : 0,
        transition: "opacity 240ms cubic-bezier(0.22, 1, 0.36, 1)",
      }}
      className="fixed inset-0 z-50 flex items-center justify-center backdrop-blur-[4px] p-4"
      onClick={requestClose}
    >
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{
          transform: isExpanded ? "translate3d(0, 0, 0) scale(1, 1)" : collapsedTransform,
          opacity: phase === "closing" ? 0 : isExpanded ? 1 : 0.72,
          borderRadius: isExpanded ? "34px" : "999px",
          transition:
            phase === "from"
              ? "none"
              : "transform 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease, border-radius 300ms cubic-bezier(0.22, 1, 0.36, 1)",
          willChange: "transform, opacity",
        }}
        className="glass-sheet w-full max-w-[460px] overflow-hidden outline-none"
      >
        <div
          style={{
            opacity: isExpanded ? 1 : 0,
            transition: isExpanded
              ? "opacity 220ms ease 100ms"
              : "opacity 110ms ease",
          }}
          className="p-6 space-y-4"
        >
          {/* Header */}
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-[15.5px] font-semibold">
                Уведомления VPN (HUD)
              </h2>
              <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">
                Наведите на зону для предпросмотра на экране, кликните для выбора
              </p>
            </div>
            <button
              type="button"
              onClick={requestClose}
              className="pill-control w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>

          {/* 3x2 Interactive Screen Position Picker */}
          <div
            onMouseLeave={handleLeaveGrid}
            style={{
              backgroundColor: "var(--bg-shell)",
              borderTop: "2px solid var(--border-top-strong)",
            }}
            className="rounded-[24px] p-3 grid grid-cols-3 grid-rows-2 gap-2.5 h-[164px]"
          >
            {HUD_POSITIONS.map((pos) => {
              const active = position === pos.id;
              const isHovered = hoveredPos === pos.id;
              return (
                <button
                  key={pos.id}
                  type="button"
                  onMouseEnter={() => handleHoverPos(pos.id)}
                  onClick={() => onChangePosition(pos.id)}
                  style={
                    active
                      ? {
                          backgroundColor: "var(--accent-soft)",
                          borderTop: "2px solid var(--border-accent)",
                          boxShadow: "inset 0 0 0 1.5px var(--border-accent)",
                        }
                      : isHovered
                        ? {
                            backgroundColor: "var(--bg-control-active)",
                            borderTop: "2px solid var(--border-top-strong)",
                          }
                        : {
                            backgroundColor: "var(--bg-control)",
                            borderTop: "2px solid var(--border-top)",
                          }
                  }
                  className="btn-tactile rounded-[18px] p-2.5 flex flex-col items-center justify-center gap-1 cursor-pointer"
                >
                  <span
                    className={`text-[18px] leading-none font-bold transition-transform duration-200 ${
                      active || isHovered
                        ? "text-[var(--accent)] scale-110"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {pos.arrow}
                  </span>
                  <span
                    className={`text-[12px] font-semibold ${
                      active || isHovered
                        ? "text-[var(--text-primary)]"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {pos.label}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Timing sliders + Default reset button */}
          <div
            style={{
              backgroundColor: "var(--bg-control)",
              borderTop: "2px solid var(--border-top)",
            }}
            className="rounded-[24px] p-4 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] text-[var(--text-secondary)]">
                Анимация:{" "}
                <strong className="text-[var(--text-primary)]">
                  {HUD_POSITIONS.find((p) => p.id === previewPos)?.slideHint}
                </strong>
              </span>
              <button
                type="button"
                disabled={isDefaultTiming}
                onClick={() =>
                  onChangeTiming({
                    hudAnimMs: DEFAULT_SETTINGS.hudAnimMs,
                    hudStayMs: DEFAULT_SETTINGS.hudStayMs,
                  })
                }
                style={{
                  backgroundColor: "var(--bg-card)",
                  borderTop: "2px solid var(--border-top)",
                }}
                className="btn-tactile h-[26px] px-3 rounded-full text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35 cursor-pointer"
              >
                По умолчанию
              </button>
            </div>

            <div className="flex flex-col gap-2">
              <PillSlider
                label="Появление / убирание"
                valueText={`${animMs} мс`}
                value={animMs}
                min={140}
                max={900}
                step={20}
                onChange={(hudAnimMs) => onChangeTiming({ hudAnimMs })}
              />
              <PillSlider
                label="Длительность показа"
                valueText={`${(stayMs / 1000).toFixed(1)} с`}
                value={stayMs}
                min={1000}
                max={8000}
                step={100}
                onChange={(hudStayMs) => onChangeTiming({ hudStayMs })}
              />
            </div>
          </div>

          {/* Actions */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleTest}
              className="pill-primary h-[40px] px-4 text-[13px] font-semibold cursor-pointer"
            >
              Тест уведомления
            </button>
            <button
              type="button"
              onClick={requestClose}
              className="pill-control h-[40px] px-4 text-[13px] font-semibold cursor-pointer"
            >
              Готово
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
