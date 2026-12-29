import { useState } from "react";
import { BanIcon, ChevronRightIcon, RouteIcon, ShieldIcon } from "../components/Icons";
import { RuleListDrawer } from "../components/RuleListDrawer";
import { AppSettings, DEFAULT_SETTINGS } from "../types";

interface RulesProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onShowToast: (msg: string, type?: "success" | "error" | "info") => void;
}

function ToggleSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      style={
        checked
          ? {
              backgroundColor: "var(--accent)",
              borderTop: "2px solid rgba(255,255,255,0.22)",
              boxShadow: "0 4px 14px rgba(139, 92, 246, 0.35)",
            }
          : {
              backgroundColor: "var(--bg-control)",
              borderTop: "2px solid var(--border-top)",
            }
      }
      className="group relative w-12 h-7 rounded-full transition-[background-color,box-shadow] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] cursor-pointer shrink-0"
    >
      <span
        className={`block w-5 h-5 rounded-full bg-white shadow-md will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] ${
          checked
            ? "translate-x-[23px] origin-right group-active:scale-x-[1.18]"
            : "translate-x-[4px] origin-left group-active:scale-x-[1.18]"
        }`}
      />
    </button>
  );
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

export function Rules({ settings, onUpdateSettings, onShowToast }: RulesProps) {
  const [ruleDrawer, setRuleDrawer] = useState<"whitelist" | "blacklist" | "apps" | null>(null);
  const isGlobal = settings.routingMode === "global";

  return (
    <div className="h-full overflow-y-auto px-6 pb-6 pt-1 flex flex-col gap-4">
      {/* Mode selector card */}
      <div
        className="glass-card rounded-[30px] p-4 flex items-center justify-between gap-4 animate-card-enter"
        style={{ animationDelay: "0ms" }}
      >
        <div className="min-w-0">
          <div className="text-[14.5px] font-bold">Режим маршрутизации</div>
          <div className="text-[12px] text-[var(--text-secondary)] mt-0.5">
            {isGlobal
              ? "Весь трафик идёт через прокси — списки и фильтр рекламы временно отключены"
              : "Списки Whitelist, Blacklist, приложения и фильтр рекламы активны"}
          </div>
        </div>

        <div className="segmented w-[260px] shrink-0">
          <div
            aria-hidden="true"
            className="segmented-thumb"
            style={{
              transform: isGlobal ? "translateX(calc(100% + 4px))" : "translateX(0)",
            }}
          />
          <button
            type="button"
            onClick={() => onUpdateSettings({ routingMode: "rule" })}
            className={`relative z-10 h-[34px] rounded-full text-[13px] font-semibold transition-colors cursor-pointer ${
              !isGlobal
                ? "text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            По правилам
          </button>
          <button
            type="button"
            onClick={() => onUpdateSettings({ routingMode: "global" })}
            className={`relative z-10 h-[34px] rounded-full text-[13px] font-semibold transition-colors cursor-pointer ${
              isGlobal
                ? "text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            Глобальный
          </button>
        </div>
      </div>

      {/* Main lists grid — strictly symmetrical 2-column height */}
      <div
        className={`grid grid-cols-2 gap-4 items-stretch transition-opacity duration-200 ${
          isGlobal ? "opacity-60" : "opacity-100"
        }`}
      >
        {/* Left: Whitelist + Blacklist */}
        <section
          className="flex flex-col gap-2.5 animate-card-enter"
          style={{ animationDelay: "60ms" }}
        >
          <span className="px-2 font-num text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            Домены и IP
          </span>
          <div className="glass-card flex-1 rounded-[32px] p-3 flex flex-col gap-2.5 justify-between">
            <button
              type="button"
              onClick={() => setRuleDrawer("whitelist")}
              style={{ borderRadius: "20px" }}
              className="group pill-row w-full px-4 py-3.5 flex items-center justify-between gap-3 active:scale-[0.985] cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  style={{ backgroundColor: "var(--accent-soft)" }}
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
                >
                  <ShieldIcon className="w-5 h-5 text-[var(--accent)]" />
                </div>
                <div className="text-left min-w-0">
                  <div className="text-[14px] font-bold truncate">Whitelist (напрямую)</div>
                  <div className="text-[12px] text-[var(--text-secondary)] truncate">
                    В обход прокси напрямую
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-[var(--text-secondary)] shrink-0">
                <span
                  style={{ backgroundColor: "var(--bg-card)" }}
                  className="text-[12px] font-num font-bold px-2.5 py-0.5 rounded-full"
                >
                  {settings.whitelist.length}
                </span>
                <ChevronRightIcon className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
              </div>
            </button>

            <button
              type="button"
              onClick={() => setRuleDrawer("blacklist")}
              style={{ borderRadius: "20px" }}
              className="group pill-row w-full px-4 py-3.5 flex items-center justify-between gap-3 active:scale-[0.985] cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  style={{ backgroundColor: "var(--danger-soft)" }}
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
                >
                  <BanIcon className="w-5 h-5 text-[var(--danger)]" />
                </div>
                <div className="text-left min-w-0">
                  <div className="text-[14px] font-bold truncate">Blacklist (блокировка)</div>
                  <div className="text-[12px] text-[var(--text-secondary)] truncate">
                    Запросы к этим сайтам блокируются
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-[var(--text-secondary)] shrink-0">
                <span
                  style={{ backgroundColor: "var(--bg-card)" }}
                  className="text-[12px] font-num font-bold px-2.5 py-0.5 rounded-full"
                >
                  {settings.blacklist.length}
                </span>
                <ChevronRightIcon className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
              </div>
            </button>
          </div>
        </section>

        {/* Right: Apps + Adblock */}
        <section
          className="flex flex-col gap-2.5 animate-card-enter"
          style={{ animationDelay: "110ms" }}
        >
          <span className="px-2 font-num text-[12px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
            Приложения и фильтры
          </span>
          <div className="glass-card flex-1 rounded-[32px] p-3 flex flex-col gap-2.5 justify-between">
            <button
              type="button"
              onClick={() => setRuleDrawer("apps")}
              style={{ borderRadius: "20px" }}
              className="group pill-row w-full px-4 py-3.5 flex items-center justify-between gap-3 active:scale-[0.985] cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  style={{ backgroundColor: "var(--success-soft)" }}
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
                >
                  <RouteIcon className="w-5 h-5 text-[var(--success)]" />
                </div>
                <div className="text-left min-w-0">
                  <div className="text-[14px] font-bold truncate">Приложения (напрямую)</div>
                  <div className="text-[12px] text-[var(--text-secondary)] truncate">
                    Выбор из запущенных процессов
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 text-[var(--text-secondary)] shrink-0">
                <span
                  style={{ backgroundColor: "var(--bg-card)" }}
                  className="text-[12px] font-num font-bold px-2.5 py-0.5 rounded-full"
                >
                  {settings.bypassApps.length}
                </span>
                <ChevronRightIcon className="w-4 h-4 transition-transform duration-200 group-hover:translate-x-0.5" />
              </div>
            </button>

            <div
              style={{ borderRadius: "20px" }}
              className="pill-row w-full px-4 py-3.5 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  style={{ backgroundColor: "var(--warn-soft)" }}
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
                >
                  <BanIcon className="w-5 h-5 text-[var(--warn)]" />
                </div>
                <div className="text-left min-w-0">
                  <div className="text-[14px] font-bold truncate">Реклама и трекеры</div>
                  <div className="text-[12px] text-[var(--text-secondary)] truncate">
                    Оффлайн-фильтр рекламных доменов
                  </div>
                </div>
              </div>
              <ToggleSwitch
                checked={settings.blockAds}
                onChange={(blockAds) => onUpdateSettings({ blockAds })}
              />
            </div>
          </div>
        </section>
      </div>

      {/* Drawers with Reset button */}
      <RuleListDrawer
        open={ruleDrawer === "whitelist"}
        title="Whitelist (напрямую)"
        subtitle="Домены и IP, которые идут в обход прокси (работает в режиме Rule)"
        items={settings.whitelist}
        accent="whitelist"
        canReset={!arraysEqual(settings.whitelist, DEFAULT_SETTINGS.whitelist)}
        onReset={() => {
          onUpdateSettings({ whitelist: [...DEFAULT_SETTINGS.whitelist] });
          onShowToast("Whitelist сброшен по умолчанию", "info");
        }}
        onChange={(whitelist) => onUpdateSettings({ whitelist })}
        onClose={() => setRuleDrawer(null)}
      />

      <RuleListDrawer
        open={ruleDrawer === "blacklist"}
        title="Blacklist (блокировка)"
        subtitle="Запросы к этим доменам и IP будут заблокированы (работает в режиме Rule)"
        items={settings.blacklist}
        accent="blacklist"
        canReset={settings.blacklist.length > 0}
        onReset={() => {
          onUpdateSettings({ blacklist: [] });
          onShowToast("Blacklist очищен", "info");
        }}
        onChange={(blacklist) => onUpdateSettings({ blacklist })}
        onClose={() => setRuleDrawer(null)}
      />

      <RuleListDrawer
        open={ruleDrawer === "apps"}
        title="Приложения (напрямую)"
        subtitle="Весь трафик (TCP и UDP) указанных программ пойдёт в обход прокси (режим Rule)"
        items={settings.bypassApps}
        accent="whitelist"
        placeholder="Discord.exe, discord, Telegram.exe..."
        preserveCase
        showRunningProcesses
        canReset={settings.bypassApps.length > 0}
        onReset={() => {
          onUpdateSettings({ bypassApps: [] });
          onShowToast("Список приложений очищен", "info");
        }}
        emptyText="Список пуст. Выберите процесс ниже или введите имя вручную."
        onChange={(bypassApps) => onUpdateSettings({ bypassApps })}
        onClose={() => setRuleDrawer(null)}
      />
    </div>
  );
}
