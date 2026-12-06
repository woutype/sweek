import { ReactNode, useEffect, useState } from "react";

interface AnimatedModalProps {
  open: boolean;
  onClose: () => void;
  maxWidthClass?: string;
  children: (requestClose: () => void) => ReactNode;
}

/**
 * Reusable 60 FPS modal container with smooth enter AND exit animations,
 * Escape key handling, and click-outside dismissal.
 */
export function AnimatedModal({
  open,
  onClose,
  maxWidthClass = "max-w-[440px]",
  children,
}: AnimatedModalProps) {
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setRendered(true);
      setClosing(false);
    } else if (rendered) {
      setClosing(true);
      const t = window.setTimeout(() => {
        setRendered(false);
        setClosing(false);
      }, 180);
      return () => window.clearTimeout(t);
    }
  }, [open, rendered]);

  const requestClose = () => {
    if (closing) return;
    setClosing(true);
    window.setTimeout(() => {
      onClose();
    }, 175);
  };

  useEffect(() => {
    if (!rendered || closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!rendered) return null;

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-4 ${
        closing ? "animate-backdrop-out" : "animate-backdrop-in"
      }`}
      onClick={requestClose}
    >
      <div
        className={`glass-sheet w-full ${maxWidthClass} rounded-[28px] shadow-2xl ${
          closing ? "animate-modal-out" : "animate-modal-in"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {children(requestClose)}
      </div>
    </div>
  );
}
