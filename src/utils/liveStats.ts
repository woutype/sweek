import { useSyncExternalStore } from "react";
import { ConnectionState } from "../types";
import { onCoreTraffic } from "./tauri";

const INITIAL_HISTORY = Array(24).fill(0) as number[];

export interface LiveStatsSnapshot {
  sessionSeconds: number;
  downHistory: number[];
  upHistory: number[];
  totalDown: number;
  totalUp: number;
}

let snapshot: LiveStatsSnapshot = {
  sessionSeconds: 0,
  downHistory: INITIAL_HISTORY,
  upHistory: INITIAL_HISTORY,
  totalDown: 0,
  totalUp: 0,
};

const listeners = new Set<() => void>();
let sessionTimer: number | null = null;
let trafficSubscribed = false;
let unlistenTraffic: (() => void) | null = null;
// Incremented on every subscribe/dispose so a late-resolving `listen()` from an
// already disposed subscription (e.g. React StrictMode double effects) unsubscribes
// itself instead of leaking a second listener that would double-count traffic.
let trafficGeneration = 0;
let connectedAtMs: number | null = null;
let lastTrafficAtMs = 0;
let isHidden = typeof document !== "undefined" ? document.hidden : false;

function emit() {
  for (const l of listeners) {
    l();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): LiveStatsSnapshot {
  return snapshot;
}

function computeSessionSeconds(): number {
  if (connectedAtMs === null) return 0;
  return Math.max(0, Math.floor((Date.now() - connectedAtMs) / 1000));
}

function startSessionTimerIfNeeded() {
  if (sessionTimer !== null || connectedAtMs === null || isHidden) return;
  sessionTimer = window.setInterval(() => {
    if (connectedAtMs === null || isHidden) return;
    // If core-traffic already emitted recently, skip duplicate re-render
    if (Date.now() - lastTrafficAtMs < 1100) return;
    const nextSec = computeSessionSeconds();
    if (nextSec !== snapshot.sessionSeconds) {
      snapshot = {
        ...snapshot,
        sessionSeconds: nextSec,
      };
      emit();
    }
  }, 1000);
}

function stopSessionTimer() {
  if (sessionTimer !== null) {
    window.clearInterval(sessionTimer);
    sessionTimer = null;
  }
}

export function setLiveStatsHidden(hidden: boolean) {
  if (isHidden === hidden) return;
  isHidden = hidden;
  if (hidden) {
    stopSessionTimer();
  } else {
    if (connectedAtMs !== null) {
      snapshot = {
        ...snapshot,
        sessionSeconds: computeSessionSeconds(),
      };
      emit();
      startSessionTimerIfNeeded();
    }
  }
}

export function ensureTrafficListener() {
  if (trafficSubscribed) return;
  trafficSubscribed = true;
  const generation = ++trafficGeneration;
  void onCoreTraffic((sample) => {
    lastTrafficAtMs = Date.now();
    snapshot = {
      ...snapshot,
      sessionSeconds: connectedAtMs !== null ? computeSessionSeconds() : snapshot.sessionSeconds,
      downHistory: [...snapshot.downHistory.slice(1), sample.down],
      upHistory: [...snapshot.upHistory.slice(1), sample.up],
      totalDown: snapshot.totalDown + sample.down,
      totalUp: snapshot.totalUp + sample.up,
    };
    if (!isHidden) {
      emit();
    }
  }).then((fn) => {
    if (generation !== trafficGeneration || !trafficSubscribed) {
      fn();
      return;
    }
    unlistenTraffic = fn;
  });
}

export function disposeTrafficListener() {
  trafficSubscribed = false;
  trafficGeneration++;
  if (unlistenTraffic) {
    unlistenTraffic();
    unlistenTraffic = null;
  }
}

export function resetTotalTraffic() {
  snapshot = {
    ...snapshot,
    totalDown: 0,
    totalUp: 0,
  };
  if (!isHidden) {
    emit();
  }
}

export function syncLiveStatsConnection(
  connectionState: ConnectionState,
  startedAtMs?: number | null
) {
  stopSessionTimer();

  if (connectionState !== "connected") {
    connectedAtMs = null;
    lastTrafficAtMs = 0;
    snapshot = {
      ...snapshot,
      sessionSeconds: 0,
      downHistory: INITIAL_HISTORY,
      upHistory: INITIAL_HISTORY,
    };
    emit();
    return;
  }

  if (startedAtMs != null && startedAtMs > 0) {
    connectedAtMs = startedAtMs;
    snapshot = {
      ...snapshot,
      sessionSeconds: computeSessionSeconds(),
    };
    emit();
  } else if (connectedAtMs === null) {
    connectedAtMs = Date.now();
  }
  startSessionTimerIfNeeded();
}

export function useLiveStats(): LiveStatsSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot);
}
