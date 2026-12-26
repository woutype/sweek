import { useEffect, useRef, useState } from "react";
import { AnimatedModal } from "./AnimatedModal";
import { CloseIcon, PlusIcon } from "./Icons";
import { parseRuleEntries } from "../utils/proxyParser";

interface RuleListDrawerProps {
  open: boolean;
  title: string;
  subtitle: string;
  items: string[];
  accent: "whitelist" | "blacklist";
  placeholder?: string;
  preserveCase?: boolean;
  emptyText?: string;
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
  emptyText = "Список пока пуст. Введите домен или IP выше.",
  onChange,
  onClose,
}: RuleListDrawerProps) {
  const [input, setInput] = useState("");
  const [removingSet, setRemovingSet] = useState<Record<string, boolean>>({});
  const removeTimersRef = useRef<number[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    return () => {
      for (const t of removeTimersRef.current) window.clearTimeout(t);
      removeTimersRef.current = [];
    };
  }, []);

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
      if (!merged.includes(entry)) {
        merged.unshift(entry);
      }
    }
    onChange(merged);
    setInput("");
  };

  const handleRemove = (target: string) => {
    setRemovingSet((prev) => ({ ...prev, [target]: true }));
    const t = window.setTimeout(() => {
      const next = itemsRef.current.filter((i) => i !== target);
      itemsRef.current = next;
      onChange(next);
      setRemovingSet((prev) => {
        const copy = { ...prev };
        delete copy[target];
        return copy;
      });
    }, 150);
    removeTimersRef.current.push(t);
  };

  return (
    <AnimatedModal open={open} onClose={onClose} maxWidthClass="max-w-[440px]">
      {(requestClose) => (
        <div className="max-h-[80vh] min-h-0 flex flex-col p-6">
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

          <div className="text-[12px] font-num font-semibold text-[var(--text-secondary)] mb-2.5 shrink-0 pl-1">
            Добавлено ({items.length})
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto pr-1 pt-0.5 pb-2">
            {items.length === 0 ? (
              <div
                style={{
                  backgroundColor: "var(--bg-control)",
                  border: "1.5px dashed var(--border-glass)",
                }}
                className="animate-tab-enter rounded-[26px] py-8 px-4 text-center text-[13px] text-[var(--text-secondary)]"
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
                            borderTop: "2px solid rgba(76, 125, 224, 0.25)",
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
                      className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-black/20 active:scale-85 transition-all cursor-pointer"
                    >
                      <CloseIcon className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </AnimatedModal>
  );
}
