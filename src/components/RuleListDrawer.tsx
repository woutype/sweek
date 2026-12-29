import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatedModal } from "./AnimatedModal";
import { CheckIcon, CloseIcon, PlusIcon, SpinnerIcon } from "./Icons";
import { parseRuleEntries } from "../utils/proxyParser";
import { listRunningProcesses } from "../utils/tauri";

interface RuleListDrawerProps {
  open: boolean;
  title: string;
  subtitle: string;
  items: string[];
  accent: "whitelist" | "blacklist";
  placeholder?: string;
  preserveCase?: boolean;
  showRunningProcesses?: boolean;
  emptyText?: string;
  canReset?: boolean;
  onReset?: () => void;
  onChange: (next: string[]) => void;
  onClose: () => void;
}

export function RuleListDrawer({
  open,
  title,
  subtitle,
  items,
  accent,
  placeholder = "vk.com, *.ru, 192.168.0.0/16...",
  preserveCase = false,
  showRunningProcesses = false,
  emptyText = "Список пока пуст. Введите домен или IP выше.",
  canReset = false,
  onReset,
  onChange,
  onClose,
}: RuleListDrawerProps) {
  const [input, setInput] = useState("");
  const [removingSet, setRemovingSet] = useState<Record<string, boolean>>({});
  const [processes, setProcesses] = useState<string[]>([]);
  const [procFilter, setProcFilter] = useState("");
  const [loadingProcs, setLoadingProcs] = useState(false);

  const removeTimersRef = useRef<Map<string, number>>(new Map());
  const pendingRemovalsRef = useRef<Set<string>>(new Set());
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const flushPendingRemovals = useCallback(() => {
    for (const t of removeTimersRef.current.values()) {
      window.clearTimeout(t);
    }
    removeTimersRef.current.clear();
    if (pendingRemovalsRef.current.size === 0) return;
    const toRemove = new Set(pendingRemovalsRef.current);
    pendingRemovalsRef.current.clear();
    const next = itemsRef.current.filter((i) => !toRemove.has(i));
    if (next.length !== itemsRef.current.length) {
      itemsRef.current = next;
      onChangeRef.current(next);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      flushPendingRemovals();
      setInput("");
      setProcFilter("");
      setRemovingSet({});
    }
  }, [open, flushPendingRemovals]);

  useEffect(() => {
    return () => {
      flushPendingRemovals();
    };
  }, [flushPendingRemovals]);

  const refreshProcesses = useCallback(async () => {
    setLoadingProcs(true);
    try {
      const list = await listRunningProcesses();
      setProcesses(list);
    } catch {
      setProcesses([]);
    } finally {
      setLoadingProcs(false);
    }
  }, []);

  useEffect(() => {
    if (open && showRunningProcesses) {
      void refreshProcesses();
    }
  }, [open, showRunningProcesses, refreshProcesses]);

  const handleAdd = () => {
    const parsed = preserveCase
      ? input
          .split(/[\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : parseRuleEntries(input);
    if (parsed.length === 0) return;
    const merged = [...items];
    for (const entry of parsed) {
      if (pendingRemovalsRef.current.has(entry)) {
        const timerId = removeTimersRef.current.get(entry);
        if (timerId !== undefined) window.clearTimeout(timerId);
        removeTimersRef.current.delete(entry);
        pendingRemovalsRef.current.delete(entry);
        setRemovingSet((prev) => {
          if (!prev[entry]) return prev;
          const copy = { ...prev };
          delete copy[entry];
          return copy;
        });
      }
      if (!merged.includes(entry)) {
        merged.unshift(entry);
      }
    }
    onChange(merged);
    setInput("");
  };

  const handleRemove = (target: string) => {
    if (pendingRemovalsRef.current.has(target)) return;
    pendingRemovalsRef.current.add(target);
    setRemovingSet((prev) => ({ ...prev, [target]: true }));
    const t = window.setTimeout(() => {
      removeTimersRef.current.delete(target);
      pendingRemovalsRef.current.delete(target);
      const next = itemsRef.current.filter((i) => i !== target);
      itemsRef.current = next;
      onChangeRef.current(next);
      setRemovingSet((prev) => {
        const copy = { ...prev };
        delete copy[target];
        return copy;
      });
    }, 150);
    removeTimersRef.current.set(target, t);
  };

  const toggleProcess = (proc: string) => {
    const exists = items.some((i) => i.toLowerCase() === proc.toLowerCase());
    if (exists) {
      onChange(items.filter((i) => i.toLowerCase() !== proc.toLowerCase()));
    } else {
      onChange([proc, ...items]);
    }
  };

  const filteredProcesses = useMemo(() => {
    const q = procFilter.trim().toLowerCase();
    if (!q) return processes;
    return processes.filter((p) => p.toLowerCase().includes(q));
  }, [processes, procFilter]);

  return (
    <AnimatedModal
      open={open}
      onClose={onClose}
      maxWidthClass={showRunningProcesses ? "max-w-[500px]" : "max-w-[440px]"}
    >
      {(requestClose) => (
        <div className="max-h-[82vh] min-h-0 flex flex-col p-6">
          {/* Header */}
          <div className="flex items-start justify-between gap-3 mb-4 shrink-0">
            <div>
              <h2 className="font-display text-[15.5px] font-semibold">{title}</h2>
              <p className="text-[12.5px] text-[var(--text-secondary)] mt-1 leading-snug">
                {subtitle}
              </p>
            </div>
            <button
              type="button"
              onClick={requestClose}
              aria-label="Закрыть"
              title="Закрыть"
              className="pill-control w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>

          {/* Pill input + circular '+' button */}
          <div className="flex items-center gap-2 mb-4 shrink-0">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleAdd();
                }
              }}
              placeholder={placeholder}
              className="shlak-input flex-1 h-[42px] rounded-full px-4 text-[13.5px]"
            />
            <button
              type="button"
              onClick={handleAdd}
              title="Добавить"
              style={
                accent === "blacklist"
                  ? {
                      backgroundColor: "var(--danger)",
                      color: "#ffffff",
                      borderTop: "2px solid rgba(255,255,255,0.2)",
                    }
                  : undefined
              }
              className={`w-[42px] h-[42px] rounded-full flex items-center justify-center shrink-0 cursor-pointer ${
                accent === "blacklist" ? "btn-tactile" : "pill-primary"
              }`}
            >
              <PlusIcon className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 mb-2 shrink-0 pl-1">
            <span className="text-[12px] font-num font-semibold text-[var(--text-secondary)]">
              Добавлено ({items.length})
            </span>
            {onReset && (
              <button
                type="button"
                disabled={!canReset}
                onClick={() => {
                  for (const t of removeTimersRef.current.values()) window.clearTimeout(t);
                  removeTimersRef.current.clear();
                  pendingRemovalsRef.current.clear();
                  setRemovingSet({});
                  setInput("");
                  setProcFilter("");
                  onReset();
                }}
                className="pill-control h-[28px] px-3 text-[11.5px] font-semibold text-[var(--text-secondary)] hover:!text-[var(--danger)] cursor-pointer disabled:opacity-35"
              >
                Сбросить
              </button>
            )}
          </div>

          <div className="overflow-y-auto pr-1 pt-0.5 pb-2 max-h-[144px] min-h-0 shrink-0">
            {items.length === 0 ? (
              <div
                style={{
                  backgroundColor: "var(--bg-control)",
                  border: "1.5px dashed var(--border-glass)",
                }}
                className="animate-tab-enter rounded-[24px] py-5 px-4 text-center text-[12.5px] text-[var(--text-secondary)]"
              >
                {emptyText}
              </div>
            ) : (
              <div className="flex flex-wrap gap-2 content-start">
                {items.map((item) => (
                  <span
                    key={item}
                    style={
                      accent === "blacklist"
                        ? {
                            backgroundColor: "var(--danger-soft)",
                            borderTop: "2px solid var(--danger-border-top)",
                            color: "var(--danger)",
                          }
                        : {
                            backgroundColor: "var(--accent-soft)",
                            borderTop: "2px solid rgba(139, 92, 246, 0.28)",
                            color: "var(--text-primary)",
                          }
                    }
                    className={`inline-flex items-center gap-1.5 pl-3.5 pr-2 py-1.5 rounded-full text-[12.5px] font-mono ${
                      removingSet[item] ? "animate-chip-out" : "animate-chip-pop"
                    }`}
                  >
                    <span className="max-w-[260px] truncate">{item}</span>
                    <button
                      type="button"
                      onClick={() => handleRemove(item)}
                      aria-label={`Удалить ${item}`}
                      title="Удалить"
                      className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-black/20 active:scale-85 transition-transform cursor-pointer"
                    >
                      <CloseIcon className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Running Processes Picker (for apps bypass) */}
          {showRunningProcesses && (
            <div className="mt-3 pt-3 border-t border-[var(--border-glass)] flex-1 min-h-0 flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2 shrink-0">
                <span className="text-[12px] font-num font-semibold text-[var(--text-secondary)] pl-1">
                  Запущенные процессы ({filteredProcesses.length})
                </span>
                <button
                  type="button"
                  disabled={loadingProcs}
                  onClick={() => void refreshProcesses()}
                  className="pill-control h-[28px] px-3 text-[11.5px] font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  {loadingProcs && <SpinnerIcon className="w-3 h-3 animate-orbit text-[var(--accent)]" />}
                  Обновить
                </button>
              </div>

              <input
                type="text"
                value={procFilter}
                onChange={(e) => setProcFilter(e.target.value)}
                placeholder="Фильтр процессов (discord, chrome, steam...)"
                className="shlak-input w-full h-[36px] rounded-full px-3.5 text-[12.5px] shrink-0"
              />

              <div className="flex-1 min-h-[112px] overflow-y-auto pr-1 pb-1">
                {loadingProcs && processes.length === 0 ? (
                  <div className="py-6 text-center text-[12.5px] text-[var(--text-secondary)]">
                    Сканирование процессов...
                  </div>
                ) : filteredProcesses.length === 0 ? (
                  <div className="py-6 text-center text-[12.5px] text-[var(--text-secondary)]">
                    Процессы не найдены
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 content-start">
                    {filteredProcesses.map((proc) => {
                      const checked = items.some(
                        (i) => i.toLowerCase() === proc.toLowerCase()
                      );
                      return (
                        <button
                          key={proc}
                          type="button"
                          onClick={() => toggleProcess(proc)}
                          style={
                            checked
                              ? {
                                  backgroundColor: "var(--accent-soft)",
                                  borderTop: "2px solid var(--border-accent)",
                                  color: "var(--text-primary)",
                                }
                              : {
                                  backgroundColor: "var(--bg-control)",
                                  borderTop: "2px solid var(--border-top)",
                                  color: "var(--text-secondary)",
                                }
                          }
                          className="btn-tactile inline-flex items-center gap-2 h-[32px] pl-2 pr-3 rounded-full text-[12px] font-mono cursor-pointer max-w-full"
                        >
                          <span
                            style={
                              checked
                                ? { backgroundColor: "var(--accent)", color: "#ffffff" }
                                : { backgroundColor: "var(--bg-shell)" }
                            }
                            className="w-4 h-4 rounded-full flex items-center justify-center shrink-0 transition-colors"
                          >
                            {checked && <CheckIcon className="w-2.5 h-2.5" />}
                          </span>
                          <span className="truncate max-w-[180px]">{proc}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </AnimatedModal>
  );
}
