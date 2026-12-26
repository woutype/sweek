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
              <h2 className="font-display text-[16px] font-semibold">
                {isEdit ? "Редактировать прокси" : "Добавить прокси"}
              </h2>
              <button
                type="button"
                onClick={requestClose}
                aria-label="Закрыть"
                title="Закрыть"
                className="pill-control w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Shlak-style segmented pill tabs with sliding thumb */}
            {!isEdit && (
              <div className="mb-4">
                <div className="segmented w-full">
                  <div
                    aria-hidden="true"
                    className="segmented-thumb"
                    style={{
                      transform:
                        mode === "string"
                          ? "translateX(0)"
                          : "translateX(calc(100% + 4px))",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setMode("string");
                      setError(null);
                    }}
                    className={`relative z-10 h-[34px] rounded-full text-[13px] font-semibold transition-colors duration-200 cursor-pointer active:scale-[0.97] ${
                      mode === "string"
                        ? "text-[var(--text-primary)]"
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
                    className={`relative z-10 h-[34px] rounded-full text-[13px] font-semibold transition-colors duration-200 cursor-pointer active:scale-[0.97] ${
                      mode === "manual"
                        ? "text-[var(--text-primary)]"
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
                    className="shlak-input w-full rounded-[24px] px-4 py-3 text-[12.5px] font-mono resize-none"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handlePaste()}
                      className="pill-control flex items-center gap-1.5 h-[40px] px-4 text-[13px] font-semibold cursor-pointer shrink-0"
                    >
                      <ClipboardIcon className="w-4 h-4 text-[var(--accent)]" />
                      Из буфера
                    </button>
                    <input
                      type="text"
                      value={linkName}
                      onChange={(e) => setLinkName(e.target.value)}
                      placeholder="Название (опционально)"
                      className="shlak-input w-full h-[40px] rounded-full px-4 text-[13px]"
                    />
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                      Название
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Например, MyProxy"
                      className="shlak-input w-full h-[40px] rounded-full px-4 text-[13.5px]"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div className="col-span-2">
                      <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                        IP или домен
                      </label>
                      <input
                        type="text"
                        value={host}
                        onChange={(e) => setHost(e.target.value)}
                        placeholder="203.0.113.10"
                        className="shlak-input w-full h-[40px] rounded-full px-4 text-[13px] font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                        Порт
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={port}
                        onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
                        placeholder="1080"
                        className="shlak-input w-full h-[40px] rounded-full px-3 text-center text-[13px] font-num font-bold"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                      Логин (необязательно)
                    </label>
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Логин"
                      className="shlak-input w-full h-[40px] rounded-full px-4 text-[13.5px]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                      Пароль (необязательно)
                    </label>
                    <div className="relative">
                      <input
                        type={showPass ? "text" : "password"}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Пароль"
                        className="shlak-input w-full h-[40px] rounded-full pl-4 pr-11 text-[13.5px]"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((v) => !v)}
                        aria-label={showPass ? "Скрыть пароль" : "Показать пароль"}
                        title={showPass ? "Скрыть пароль" : "Показать пароль"}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] active:scale-90 transition-all cursor-pointer"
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
              <div
                style={{
                  backgroundColor: "var(--danger-soft)",
                  borderTop: "2px solid var(--danger-border-top)",
                  color: "var(--danger)",
                }}
                className="mt-3 animate-chip-pop rounded-[20px] px-4 py-2.5 text-[12.5px] font-medium text-center"
              >
                {error}
              </div>
            )}
            {testNotice && (
              <div
                style={
                  testNotice.ok
                    ? {
                        backgroundColor: "var(--success-soft)",
                        borderTop: "2px solid var(--success-border)",
                        color: "var(--success)",
                      }
                    : {
                        backgroundColor: "var(--danger-soft)",
                        borderTop: "2px solid var(--danger-border-top)",
                        color: "var(--danger)",
                      }
                }
                className="mt-3 animate-chip-pop rounded-[20px] px-4 py-2.5 text-[12.5px] font-medium text-center"
              >
                {testNotice.text}
              </div>
            )}

            {/* Action buttons */}
            <div className="grid grid-cols-2 gap-2.5 mt-5">
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleTest()}
                className="pill-control h-[42px] flex items-center justify-center gap-2 text-[14px] font-semibold cursor-pointer"
              >
                {testing ? (
                  <SpinnerIcon className="w-4 h-4 animate-orbit text-[var(--accent)]" />
                ) : (
                  <BoltIcon className="w-4 h-4 text-[var(--accent)]" />
                )}
                Проверить
              </button>
              <button
                type="button"
                onClick={handleSave}
                className="pill-primary h-[42px] text-[14px] font-semibold cursor-pointer"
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
