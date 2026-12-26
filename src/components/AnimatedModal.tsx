import { ReactNode, useCallback, useEffect, useRef, useState } from "react";

interface AnimatedModalProps {
  open: boolean;
  onClose: () => void;
  maxWidthClass?: string;
  children: (requestClose: () => void) => ReactNode;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Reusable 60 FPS modal container with smooth enter AND exit animations,
 * Escape key handling, focus containment/restoration, and click-outside dismissal.
 */
export function AnimatedModal({
  open,
  onClose,
  maxWidthClass = "max-w-[440px]",
  children,
}: AnimatedModalProps) {
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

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
      setClosing(false);
    } else if (renderedRef.current) {
      setClosing(true);
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = window.setTimeout(() => {
        closeTimerRef.current = null;
        setRendered(false);
        setClosing(false);
      }, 175);
    }
  }, [open]);

  useEffect(() => {
    if (open && rendered) {
      const raf = window.requestAnimationFrame(() => {
        if (dialogRef.current && !dialogRef.current.contains(document.activeElement)) {
          dialogRef.current.focus({ preventScroll: true });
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

  const requestClose = useCallback(() => {
    if (closing) return;
    onClose();
  }, [closing, onClose]);

  useEffect(() => {
    if (!rendered || closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (focusables.length === 0) {
          e.preventDefault();
          dialogRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !dialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !dialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rendered, closing, requestClose]);

  if (!rendered) return null;

  return (
    <div
      style={{ backgroundColor: "var(--bg-overlay)" }}
      className={`fixed inset-0 z-50 flex items-center justify-center backdrop-blur-[4px] p-4 ${
        closing ? "animate-backdrop-out" : "animate-backdrop-in"
      }`}
      onClick={requestClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        className={`glass-sheet w-full ${maxWidthClass} rounded-[34px] outline-none ${
          closing ? "animate-modal-out" : "animate-modal-in"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {children(requestClose)}
      </div>
    </div>
  );
}
