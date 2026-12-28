import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { HudPosition } from "../types";
import type { HudPayload } from "../utils/tauri";

function getHiddenTransform(position: HudPosition): string {
  switch (position) {
    case "top-center":
      return "translate3d(0, -135%, 0) scale(0.96)";
    case "bottom-center":
      return "translate3d(0, 135%, 0) scale(0.96)";
    case "top-left":
    case "bottom-left":
      return "translate3d(-120%, 0, 0) scale(0.96)";
    case "top-right":
    case "bottom-right":
    default:
      return "translate3d(120%, 0, 0) scale(0.96)";
  }
}

function getJustifyClass(position: HudPosition): string {
  if (position.endsWith("left")) return "justify-start";
  if (position.endsWith("center")) return "justify-center";
  return "justify-end";
}

function getAlignClass(position: HudPosition, overlay: boolean): string {
  if (!overlay) return "items-center";
  return position.startsWith("top-") ? "items-start" : "items-end";
}

export function HudOverlay() {
  const [payload, setPayload] = useState<HudPayload | null>(null);
  const [visible, setVisible] = useState(false);
  const [disableTransition, setDisableTransition] = useState(false);

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";

    let unlistenShow: (() => void) | undefined;
    let unlistenHide: (() => void) | undefined;
    let disposed = false;
    let raf1 = 0;
    let raf2 = 0;
    let isCurrentlyVisible = false;
    let currentPos: string | null = null;
    let currentPreview: boolean | null = null;

    const cancelPendingRafs = () => {
      if (raf1) {
        window.cancelAnimationFrame(raf1);
        raf1 = 0;
      }
      if (raf2) {
        window.cancelAnimationFrame(raf2);
        raf2 = 0;
      }
    };

    const applyHudPayload = (next: HudPayload) => {
      if (disposed) return;
      const isLight = next.theme === "light";
      document.documentElement.classList.toggle("light", isLight);
      document.documentElement.classList.toggle("dark", !isLight);

      const nextPos = next.position || "bottom-right";
      const morphInPlace =
        isCurrentlyVisible && currentPos === nextPos && currentPreview === next.preview;

      currentPos = nextPos;
      currentPreview = next.preview;
      cancelPendingRafs();

      if (morphInPlace) {
        setDisableTransition(false);
        setPayload(next);
        setVisible(true);
        return;
      }

      // Reset to off-screen without transition on the reset frame if showing or changing position,
      // then re-enable transition and slide in from the new edge.
      isCurrentlyVisible = false;
      setDisableTransition(true);
      setVisible(false);
      setPayload(next);
      raf1 = window.requestAnimationFrame(() => {
        raf1 = 0;
        raf2 = window.requestAnimationFrame(() => {
          raf2 = 0;
          if (!disposed) {
            isCurrentlyVisible = true;
            setDisableTransition(false);
            setVisible(true);
          }
        });
      });
    };

    void (async () => {
      try {
        const fn = await listen<HudPayload>("hud-show", (event) => {
          applyHudPayload(event.payload);
        });
        if (disposed) {
          fn();
          return;
        }
        unlistenShow = fn;

        const pending = await invoke<HudPayload | null>("hud_take_pending");
        if (!disposed && pending) {
          applyHudPayload(pending);
        }
      } catch {
        // ignore outside Tauri runtime
      }
    })();

    void listen("hud-hide", () => {
      cancelPendingRafs();
      setDisableTransition(false);
      isCurrentlyVisible = false;
      setVisible(false);
    }).then((fn) => {
      if (disposed) fn();
      else unlistenHide = fn;
    });

    return () => {
      disposed = true;
      cancelPendingRafs();
      unlistenShow?.();
      unlistenHide?.();
    };
  }, []);

  if (!payload) {
    return <div className="w-screen h-screen bg-transparent pointer-events-none" />;
  }

  const pos = (payload.position as HudPosition) || "bottom-right";
  const isConnected = payload.connected;
  const isLoading = Boolean(payload.loading);
  const isOverlay = Boolean(payload.overlay);
  const isPreview = payload.preview;
  const animMs = Math.max(120, Math.min(1500, payload.animMs || 340));
  const opacityMs = Math.max(100, Math.round(animMs * 0.72));

  return (
    <div
      className={`w-screen h-screen bg-transparent pointer-events-none flex overflow-hidden ${
        isOverlay ? "p-4" : "px-4 py-2"
      } ${getAlignClass(pos, isOverlay)} ${getJustifyClass(pos)}`}
    >
      <div
        style={{
          backgroundColor: "var(--bg-card)",
          borderTop: isPreview
            ? "2px dashed var(--border-accent)"
            : isLoading
              ? "2px solid var(--border-accent)"
              : isConnected
                ? "2px solid var(--success-border)"
                : "2px solid var(--border-top-strong)",
          boxShadow: isPreview
            ? "0 4px 12px rgba(0, 0, 0, 0.25)"
            : "0 6px 16px rgba(0, 0, 0, 0.38)",
          transform: visible ? "translate3d(0, 0, 0) scale(1)" : getHiddenTransform(pos),
          opacity: visible ? (isPreview ? 0.62 : 1) : 0,
          transition: disableTransition
            ? "none"
            : `transform ${animMs}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${opacityMs}ms cubic-bezier(0.22, 1, 0.36, 1)`,
          willChange: "transform, opacity",
        }}
        className="rounded-full pl-3.5 pr-3 py-2.5 flex items-center gap-2.5 max-w-[408px]"
      >
        {/* Status indicator: spinner while connecting/disconnecting, glowing dot when settled */}
        {isLoading ? (
          <span
            aria-hidden="true"
            className="inline-block h-3.5 w-3.5 shrink-0 rounded-full border-2 border-[var(--accent)]/30 border-t-[var(--accent)] animate-spin"
          />
        ) : (
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            {isConnected && (
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--success)] opacity-70" />
            )}
            <span
              className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                isConnected
                  ? "bg-[var(--success)] shadow-[0_0_10px_rgba(76,195,138,0.8)]"
                  : "bg-[var(--text-secondary)]"
              }`}
            />
          </span>
        )}

        {/* Status label + Country/Server */}
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`font-display text-[13px] font-semibold whitespace-nowrap ${
              isConnected || isLoading ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]"
            }`}
          >
            {payload.title}
          </span>

          {(isConnected || isLoading) && payload.country && (
            <span className="text-[12.5px] font-semibold text-[var(--text-secondary)] truncate max-w-[115px]">
              {payload.country}
            </span>
          )}

          {!isConnected && !isLoading && (
            <span className="text-[12px] font-medium text-[var(--text-secondary)]/80 whitespace-nowrap">
              Напрямую
            </span>
          )}
        </div>

        {/* Metrics pills (ping + speed) */}
        {isConnected && (payload.latencyMs != null || payload.speedMbps != null) && (
          <div className="flex items-center gap-1.5 shrink-0 ml-0.5">
            {payload.latencyMs != null && (
              <span
                style={{
                  backgroundColor: "var(--success-soft)",
                  color: "var(--success)",
                }}
                className="px-2.5 py-0.5 rounded-full text-[11px] font-num font-bold whitespace-nowrap"
              >
                {payload.latencyMs} ms
              </span>
            )}
            {payload.speedMbps != null && (
              <span
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
                className="px-2.5 py-0.5 rounded-full text-[11px] font-num font-bold whitespace-nowrap"
              >
                {payload.speedMbps.toFixed(1)} МБ/с
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
