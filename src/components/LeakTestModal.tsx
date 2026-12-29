import { LeakCheckReport } from "../types";
import { AnimatedModal } from "./AnimatedModal";
import { CloseIcon, RadarIcon, SpinnerIcon } from "./Icons";

interface LeakTestModalProps {
  open: boolean;
  loading: boolean;
  report: LeakCheckReport | null;
  error: string | null;
  onRetry: () => void;
  onOpenFullCheck: () => void;
  onClose: () => void;
}

export function LeakTestModal({
  open,
  loading,
  report,
  error,
  onRetry,
  onOpenFullCheck,
  onClose,
}: LeakTestModalProps) {
  return (
    <AnimatedModal open={open} onClose={onClose} maxWidthClass="max-w-[460px]">
      {(requestClose) => (
        <div className="p-6 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                style={{ backgroundColor: "var(--accent-soft)" }}
                className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
              >
                <RadarIcon className="w-4.5 h-4.5 text-[var(--accent)]" />
              </div>
              <div className="min-w-0">
                <div className="font-display text-[15.5px] font-semibold truncate">
                  Тест утечек
                </div>
                <div className="text-[11.5px] text-[var(--text-secondary)] truncate">
                  IPv4, IPv6 и системный DNS (DoH)
                </div>
              </div>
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

          {loading ? (
            <div
              style={{ backgroundColor: "var(--bg-shell)" }}
              className="rounded-[24px] p-7 flex flex-col items-center justify-center gap-2.5 text-[var(--text-secondary)]"
            >
              <SpinnerIcon className="w-6 h-6 animate-orbit text-[var(--accent)]" />
              <div className="text-[13px] font-semibold">Проверяем соединение и утечки...</div>
            </div>
          ) : error ? (
            <div
              style={{ backgroundColor: "var(--danger-soft)", color: "var(--danger)" }}
              className="rounded-[22px] p-4 text-[13px] font-medium break-words"
            >
              Ошибка проверки: {error}
            </div>
          ) : report ? (
            <div className="flex flex-col gap-2.5">
              {/* IPv4 */}
              <div
                style={{ backgroundColor: "var(--bg-shell)", borderRadius: "20px" }}
                className="px-4 py-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-[12px] text-[var(--text-secondary)] font-medium">
                    Внешний IPv4
                  </div>
                  <div className="text-[13.5px] font-mono font-semibold truncate">
                    {report.ipv4Ok
                      ? `${report.ipv4 ?? "—"} • ${report.country ?? "—"}`
                      : report.ipv4Error ?? "Нет ответа"}
                  </div>
                </div>
                <span
                  style={{
                    backgroundColor: report.ipv4Ok ? "var(--success-soft)" : "var(--danger-soft)",
                    color: report.ipv4Ok ? "var(--success)" : "var(--danger)",
                  }}
                  className="text-[11px] font-num font-bold px-2.5 py-1 rounded-full shrink-0"
                >
                  {report.ipv4Ok ? `${report.latencyMs ?? 0} ms` : "Ошибка"}
                </span>
              </div>

              {/* IPv6 */}
              <div
                style={{ backgroundColor: "var(--bg-shell)", borderRadius: "20px" }}
                className="px-4 py-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-[12px] text-[var(--text-secondary)] font-medium">
                    Защита от утечки IPv6
                  </div>
                  <div className="text-[13px] font-semibold truncate">
                    {report.ipv6Leaked
                      ? report.ipv6Addr ?? "IPv6 доступен напрямую"
                      : "IPv6 заблокирован"}
                  </div>
                </div>
                <span
                  style={{
                    backgroundColor: report.ipv6Leaked ? "var(--warn-soft)" : "var(--success-soft)",
                    color: report.ipv6Leaked ? "var(--warn)" : "var(--success)",
                  }}
                  className="text-[11px] font-num font-bold px-2.5 py-1 rounded-full shrink-0"
                >
                  {report.ipv6Leaked ? "Риск" : "Чисто"}
                </span>
              </div>

              {/* Windows System DoH */}
              <div
                style={{ backgroundColor: "var(--bg-shell)", borderRadius: "20px" }}
                className="px-4 py-3 flex flex-col gap-2"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[12px] text-[var(--text-secondary)] font-medium">
                      Системный DNS (DoH)
                    </div>
                    <div className="text-[13px] font-semibold truncate">
                      {report.systemDoh.length > 0
                        ? "Обнаружен сторонний DoH"
                        : "Конфликтов не найдено"}
                    </div>
                  </div>
                  <span
                    style={{
                      backgroundColor:
                        report.systemDoh.length > 0 ? "var(--warn-soft)" : "var(--success-soft)",
                      color: report.systemDoh.length > 0 ? "var(--warn)" : "var(--success)",
                    }}
                    className="text-[11px] font-num font-bold px-2.5 py-1 rounded-full shrink-0"
                  >
                    {report.systemDoh.length > 0 ? "Внимание" : "Чисто"}
                  </span>
                </div>
                {report.systemDoh.length > 0 && (
                  <div className="text-[11.5px] text-[var(--text-secondary)] space-y-1">
                    <div className="font-mono text-[11px] break-all text-[var(--warn)]">
                      {report.systemDoh.join(", ")}
                    </div>
                    <div>
                      Он может обходить TUN и вызывать ошибки. В параметрах сети Windows выберите
                      автоматический DNS (DHCP) и отключите «DNS по HTTPS».
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <button
              type="button"
              disabled={loading}
              onClick={onRetry}
              className="pill-control h-[42px] px-4 flex items-center justify-center gap-2 text-[13px] font-semibold cursor-pointer"
            >
              {loading && <SpinnerIcon className="w-3.5 h-3.5 animate-orbit text-[var(--accent)]" />}
              Повторить
            </button>
            <button
              type="button"
              onClick={onOpenFullCheck}
              className="pill-primary h-[42px] px-4 flex items-center justify-center gap-2 text-[13px] font-semibold cursor-pointer"
            >
              Полная проверка
            </button>
          </div>
        </div>
      )}
    </AnimatedModal>
  );
}
