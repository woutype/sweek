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
  // Latest list for delayed removals: two quick deletions must not resurrect the first one
  // by filtering a stale `items` snapshot.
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
              <h2 className="text-[16px] font-bold tracking-tight">{title}</h2>
              <p className="text-[12px] text-[var(--text-secondary)] mt-0.5">{subtitle}</p>
            </div>
            <button
              type="button"
              onClick={requestClose}
              aria-label="Закрыть"
              title="Закрыть"
              className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-90 transition-all cursor-pointer shrink-0"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>

          {/* Input + circular '+' button */}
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
              className="flex-1 rounded-full bg-black/20 border border-[var(--border-glass)] px-4 py-2.5 text-[13px] outline-none focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-secondary)]/60"
            />
            <button
              type="button"
              onClick={handleAdd}
              title="Добавить"
              className={`btn-tactile w-10 h-10 rounded-full flex items-center justify-center shrink-0 text-white cursor-pointer shadow-md ${
                accent === "blacklist"
                  ? "bg-red-500 hover:bg-red-600 shadow-red-500/25"
                  : "bg-[var(--accent)] hover:bg-[var(--accent-strong)] shadow-violet-600/25"
              }`}
            >
              <PlusIcon className="w-4 h-4" />
            </button>
          </div>

          <div className="text-[11.5px] font-semibold text-[var(--text-secondary)] mb-2 shrink-0">
            Добавлено ({items.length})
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto pr-1.5 pt-0.5 pb-2">
            {items.length === 0 ? (
              <div className="animate-tab-enter rounded-2xl border border-dashed border-[var(--border-glass)] py-8 text-center text-[12.5px] text-[var(--text-secondary)]">
                {emptyText}
              </div>
            ) : (
              <div className="flex flex-wrap gap-2 content-start">
                {items.map((item) => (
                  <span
                    key={item}
                    className={`inline-flex items-center gap-1.5 pl-3.5 pr-2 py-1.5 rounded-full text-[12.5px] font-mono border ${
                      removingSet[item] ? "animate-chip-out" : "animate-chip-pop"
                    } ${
                      accent === "blacklist"
                        ? "bg-red-500/12 border-red-500/25 text-red-300"
                        : "bg-[var(--accent-soft)] border-[var(--border-accent)] text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="max-w-[260px] truncate">{item}</span>
                    <button
                      type="button"
                      onClick={() => handleRemove(item)}
                      aria-label={`Удалить ${item}`}
                      title="Удалить"
                      className="w-4 h-4 rounded-full flex items-center justify-center hover:bg-white/15 active:scale-85 transition-all cursor-pointer"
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
