import { useState } from "react";
import { AnimatedModal } from "./AnimatedModal";
import {
  BoltIcon,
  ClipboardIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  SpinnerIcon,
} from "./Icons";
import { ProxyItem } from "../types";
import { parseProxyInput, stripIpv6Brackets } from "../utils/proxyParser";
import { testProxyConnection } from "../utils/tauri";

interface ProxyModalProps {
  open: boolean;
  initial?: ProxyItem | null;
  onClose: () => void;
  onSave: (items: ProxyItem[], isEdit: boolean) => void;
}

export function ProxyModal({ open, initial, onClose, onSave }: ProxyModalProps) {
  const isEdit = Boolean(initial);
  const [mode, setMode] = useState<"string" | "manual">(isEdit ? "manual" : "string");

  const [rawInput, setRawInput] = useState("");
  const [linkName, setLinkName] = useState("");

  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(initial ? String(initial.port) : "1080");
  const [username, setUsername] = useState(initial?.username ?? "");
  const [password, setPassword] = useState(initial?.password ?? "");
  const [showPass, setShowPass] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testNotice, setTestNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const buildDraftItems = (): ProxyItem[] | null => {
    setError(null);
    if (mode === "string") {
      const parsed = parseProxyInput(rawInput, linkName);
      if (parsed.length === 0) {
        setError(
          "Не удалось распознать прокси. Поддерживаются форматы ip:port:user:pass и socks5://user:pass@ip:port#Имя"
        );
        return null;
      }
      return parsed;
    }

    const cleanHost = stripIpv6Brackets(host);
    const portNum = Number(port.trim());
    if (!cleanHost || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      setError("Укажите корректный хост (IP/домен) и порт от 1 до 65535");
      return null;
    }

    const nextUsername = username.trim() || undefined;
    const nextPassword = password || undefined;
    // Keep previous test results only if the connection itself did not change;
    // otherwise they would describe a different server.
    const sameEndpoint =
      initial != null &&
      initial.host === cleanHost &&
      initial.port === portNum &&
      (initial.username || undefined) === nextUsername &&
      (initial.password || undefined) === nextPassword;

    return [
      {
        ...(sameEndpoint ? initial : {}),
        id: initial?.id ?? (crypto.randomUUID?.() || `px-${Date.now()}`),
        name: name.trim() || `${cleanHost}:${portNum}`,
        protocol: "socks5",
        host: cleanHost,
        port: portNum,
        username: nextUsername,
        password: nextPassword,
      },
    ];
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setRawInput(text);
        setError(null);
      }
    } catch {
      setError("Не удалось прочитать буфер обмена — вставьте через Ctrl+V");
    }
  };

  const handleTest = async () => {
    const items = buildDraftItems();
    if (!items || items.length === 0) return;

    setTesting(true);
    setTestNotice(null);
    try {
      const target = items[0];
      const res = await testProxyConnection(target);
      if (res.ok) {
        const speedPart =
          res.speedMbps != null ? ` • ${res.speedMbps.toFixed(1)} МБ/с` : "";
        const extra = [res.country, res.exitIp].filter(Boolean).join(" • ");
        setTestNotice({
          ok: true,
          text: `Работает! ${res.latencyMs ?? 0} ms${speedPart}${extra ? ` (${extra})` : ""}`,
        });
      } else {
        setTestNotice({
          ok: false,
          text: res.error || "Прокси не отвечает",
        });
      }
    } catch (err) {
      setTestNotice({ ok: false, text: String(err) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <AnimatedModal open={open} onClose={onClose} maxWidthClass="max-w-[440px]">
      {(requestClose) => {
        const handleSave = () => {
          const items = buildDraftItems();
          if (!items) return;
          onSave(items, isEdit);
          requestClose();
        };

        return (
          <div className="p-6">
            {/* Header */}
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[16px] font-bold tracking-tight">
                {isEdit ? "Редактировать прокси" : "Добавить прокси"}
              </h2>
              <button
                type="button"
                onClick={requestClose}
                aria-label="Закрыть"
                title="Закрыть"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-white/10 active:scale-90 transition-all cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Centered pill tabs with sliding GPU indicator */}
            {!isEdit && (
              <div className="flex justify-center mb-4">
                <div className="relative grid grid-cols-2 p-1 rounded-full bg-white/[0.06] border border-[var(--border-glass)] w-[300px]">
                  <div
                    aria-hidden="true"
                    style={{
                      transform:
                        mode === "string"
                          ? "translate3d(0%, 0, 0)"
                          : "translate3d(100%, 0, 0)",
                    }}
                    className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-full bg-[var(--accent)] shadow-md shadow-violet-600/25 transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setMode("string");
                      setError(null);
                    }}
                    className={`relative z-10 py-1.5 rounded-full text-[12.5px] font-semibold transition-colors duration-200 cursor-pointer ${
                      mode === "string"
                        ? "text-white"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    По строке / ссылке
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode("manual");
                      setError(null);
                    }}
                    className={`relative z-10 py-1.5 rounded-full text-[12.5px] font-semibold transition-colors duration-200 cursor-pointer ${
                      mode === "manual"
                        ? "text-white"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    Вручную
                  </button>
                </div>
              </div>
            )}

            {/* Animated Form Body */}
            <div key={mode} className="animate-tab-enter">
              {mode === "string" ? (
                <div className="flex flex-col gap-3">
                  <textarea
                    rows={4}
                    value={rawInput}
                    onChange={(e) => setRawInput(e.target.value)}
                    placeholder={
                      "socks5://user:pass@ip:port#MyProxy\nили 203.0.113.10:1080:user:pass\n(можно вставить сразу списком)"
                    }
                    className="w-full rounded-2xl bg-black/20 border border-[var(--border-glass)] px-4 py-3 text-[12.5px] font-mono outline-none focus:border-[var(--accent)] transition-colors resize-none placeholder:text-[var(--text-secondary)]/60"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handlePaste()}
                      className="btn-tactile flex items-center gap-1.5 px-4 py-2.5 rounded-full text-[12.5px] font-medium bg-white/[0.07] hover:bg-white/[0.13] border border-[var(--border-glass)] cursor-pointer shrink-0"
                    >
                      <ClipboardIcon className="w-4 h-4 text-violet-400" />
                      Из буфера
                    </button>
                    <input
                      type="text"
                      value={linkName}
                      onChange={(e) => setLinkName(e.target.value)}
                      placeholder="Название (опционально)"
                      className="w-full rounded-full bg-black/20 border border-[var(--border-glass)] px-4 py-2.5 text-[12.5px] outline-none focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-secondary)]/60"
                    />
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1 ml-1">
                      Название
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Например, MyProxy"
                      className="w-full rounded-2xl bg-black/20 border border-[var(--border-glass)] px-4 py-2.5 text-[13px] outline-none focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-secondary)]/60"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2">
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1 ml-1">
                        IP или домен
                      </label>
                      <input
                        type="text"
                        value={host}
                        onChange={(e) => setHost(e.target.value)}
                        placeholder="203.0.113.10"
                        className="w-full rounded-2xl bg-black/20 border border-[var(--border-glass)] px-4 py-2.5 text-[13px] font-mono outline-none focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-secondary)]/60"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1 ml-1">
                        Порт
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={port}
                        onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
                        placeholder="1080"
                        className="w-full rounded-2xl bg-black/20 border border-[var(--border-glass)] px-4 py-2.5 text-[13px] font-mono outline-none focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-secondary)]/60"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1 ml-1">
                      Логин (необязательно)
                    </label>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Логин"
                      className="w-full rounded-2xl bg-black/20 border border-[var(--border-glass)] px-4 py-2.5 text-[13px] outline-none focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-secondary)]/60"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1 ml-1">
                      Пароль (необязательно)
                    </label>
                    <div className="relative">
                      <input
                        type={showPass ? "text" : "password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Пароль"
                        className="w-full rounded-2xl bg-black/20 border border-[var(--border-glass)] pl-4 pr-11 py-2.5 text-[13px] outline-none focus:border-[var(--accent)] transition-colors placeholder:text-[var(--text-secondary)]/60"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((v) => !v)}
                        aria-label={showPass ? "Скрыть пароль" : "Показать пароль"}
                        title={showPass ? "Скрыть пароль" : "Показать пароль"}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] active:scale-90 transition-all cursor-pointer"
                      >
                        {showPass ? (
                          <EyeOffIcon className="w-4 h-4" />
                        ) : (
                          <EyeIcon className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {error && (
              <div className="mt-3 animate-chip-pop rounded-2xl bg-red-500/15 border border-red-500/30 px-3.5 py-2 text-[12px] text-red-300">
                {error}
              </div>
            )}
            {testNotice && (
              <div
                className={`mt-3 animate-chip-pop rounded-2xl border px-3.5 py-2 text-[12px] ${
                  testNotice.ok
                    ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                    : "bg-red-500/15 border-red-500/30 text-red-300"
                }`}
              >
                {testNotice.text}
              </div>
            )}

            {/* Centered action buttons */}
            <div className="flex items-center justify-center gap-3 mt-5">
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTest()}
                className="btn-tactile flex items-center gap-1.5 px-5 py-2.5 rounded-full text-[13px] font-semibold bg-white/[0.08] hover:bg-white/[0.15] border border-[var(--border-glass)] cursor-pointer disabled:opacity-50"
              >
                {testing ? (
                  <SpinnerIcon className="w-4 h-4 animate-orbit text-violet-400" />
                ) : (
                  <BoltIcon className="w-4 h-4 text-violet-400" />
                )}
                Проверить
              </button>
              <button
                type="button"
                onClick={handleSave}
                className="btn-tactile px-6 py-2.5 rounded-full text-[13px] font-semibold bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white shadow-lg shadow-violet-600/30 cursor-pointer"
              >
                Сохранить
              </button>
            </div>
          </div>
        );
      }}
    </AnimatedModal>
  );
}
