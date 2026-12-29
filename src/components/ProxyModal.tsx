import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatedModal } from "./AnimatedModal";
import { GlassDropdown } from "./GlassDropdown";
import {
  BoltIcon,
  ClipboardIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  SpinnerIcon,
} from "./Icons";
import { ProxyItem, ProxyProtocol } from "../types";
import {
  isSubscriptionUrl,
  parseProxyInputDetailed,
  protocolLabel,
  stripIpv6Brackets,
} from "../utils/proxyParser";
import { fetchSubscription, testProxyConnection } from "../utils/tauri";

interface ProxyModalProps {
  open: boolean;
  initial?: ProxyItem | null;
  onClose: () => void;
  onSave: (items: ProxyItem[], isEdit: boolean) => void;
}

const PROTOCOL_OPTIONS: { value: ProxyProtocol; label: string }[] = [
  { value: "socks5", label: "SOCKS5" },
  { value: "http", label: "HTTP / HTTPS" },
  { value: "vless", label: "VLESS (Reality/TLS)" },
  { value: "vmess", label: "VMess" },
  { value: "trojan", label: "Trojan" },
  { value: "shadowsocks", label: "Shadowsocks" },
];

const SECURITY_OPTIONS: { value: "none" | "tls" | "reality"; label: string }[] = [
  { value: "none", label: "Без TLS" },
  { value: "tls", label: "TLS" },
  { value: "reality", label: "Reality" },
];

const TRANSPORT_OPTIONS: { value: "tcp" | "ws" | "grpc" | "http"; label: string }[] = [
  { value: "tcp", label: "TCP" },
  { value: "ws", label: "WebSocket" },
  { value: "grpc", label: "gRPC" },
  { value: "http", label: "HTTP / H2" },
];

export function ProxyModal({ open, initial, onClose, onSave }: ProxyModalProps) {
  const isEdit = Boolean(initial);
  const [mode, setMode] = useState<"string" | "manual">(isEdit ? "manual" : "string");

  const [rawInput, setRawInput] = useState("");
  const [linkName, setLinkName] = useState("");

  const [protocol, setProtocol] = useState<ProxyProtocol>(initial?.protocol ?? "socks5");
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [port, setPort] = useState(initial ? String(initial.port) : "1080");
  const [username, setUsername] = useState(initial?.username ?? "");
  const [password, setPassword] = useState(initial?.password ?? "");
  const [uuid, setUuid] = useState(initial?.uuid ?? "");
  const [method, setMethod] = useState(initial?.method ?? "aes-256-gcm");
  const [security, setSecurity] = useState<"none" | "tls" | "reality">(
    initial?.security ?? "none"
  );
  const [sni, setSni] = useState(initial?.sni ?? "");
  const [fingerprint, setFingerprint] = useState(initial?.fingerprint ?? "chrome");
  const [flow, setFlow] = useState(initial?.flow ?? "");
  const [publicKey, setPublicKey] = useState(initial?.publicKey ?? "");
  const [shortId, setShortId] = useState(initial?.shortId ?? "");
  const [transport, setTransport] = useState<"tcp" | "ws" | "grpc" | "http">(
    initial?.transport ?? "tcp"
  );
  const [path, setPath] = useState(initial?.path ?? "");
  const [hostHeader, setHostHeader] = useState(initial?.hostHeader ?? "");
  const [showPass, setShowPass] = useState(false);

  const [busySub, setBusySub] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testNotice, setTestNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const cancelledRef = useRef(false);

  useEffect(() => {
    cancelledRef.current = !open;
  }, [open]);

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
    };
  }, []);

  // Live auto-detection preview badge & parser warnings/errors for pasted string/link
  const stringPreview = useMemo(() => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { badge: null as string | null, warnings: [] as string[], errors: [] as string[], itemCount: 0, subCount: 0 };
    }
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const subCount = lines.filter(isSubscriptionUrl).length;
    const directLines = lines.filter((l) => !isSubscriptionUrl(l));
    const parsed =
      directLines.length > 0
        ? parseProxyInputDetailed(directLines.join("\n"))
        : { items: [], warnings: [], errors: [] };

    let badge: string | null = null;
    if (subCount > 0) {
      badge = subCount === 1 ? "Подписка (URL)" : `Подписки: ${subCount}`;
    } else if (parsed.items.length === 1) {
      badge = `Определён: ${protocolLabel(parsed.items[0].protocol)}`;
    } else if (parsed.items.length > 1) {
      const protos = Array.from(new Set(parsed.items.map((p) => protocolLabel(p.protocol)))).join(", ");
      badge = `Найдено: ${parsed.items.length} (${protos})`;
    }

    return {
      badge,
      warnings: parsed.warnings,
      errors: parsed.errors,
      itemCount: parsed.items.length,
      subCount,
    };
  }, [rawInput]);

  const detectedBadge = stringPreview.badge;

  const resolveDraftItems = async (): Promise<ProxyItem[] | null> => {
    setError(null);
    setWarning(null);
    if (mode === "string") {
      const lines = rawInput
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      const subUrls = lines.filter(isSubscriptionUrl);
      const directLines = lines.filter((l) => !isSubscriptionUrl(l));

      const collected: ProxyItem[] = [];
      const parseWarnings: string[] = [];
      const parseErrors: string[] = [];
      const pushUnique = (target: string[], entries: string[]) => {
        for (const entry of entries) {
          if (!target.includes(entry)) target.push(entry);
        }
      };

      if (directLines.length > 0) {
        const directRes = parseProxyInputDetailed(directLines.join("\n"), linkName);
        collected.push(...directRes.items);
        pushUnique(parseWarnings, directRes.warnings);
        pushUnique(parseErrors, directRes.errors);
      }

      if (subUrls.length > 0) {
        setBusySub(true);
        try {
          for (const url of subUrls) {
            const body = await fetchSubscription(url);
            if (cancelledRef.current) return null;
            const fromSub = parseProxyInputDetailed(body);
            collected.push(...fromSub.items);
            pushUnique(parseWarnings, fromSub.warnings);
            pushUnique(parseErrors, fromSub.errors);
          }
        } catch (err) {
          if (cancelledRef.current) return null;
          setError(String(err));
          return null;
        } finally {
          if (!cancelledRef.current) {
            setBusySub(false);
          }
        }
      }

      if (cancelledRef.current) return null;

      if (collected.length === 0) {
        setError(
          parseErrors.length > 0
            ? parseErrors.join(" • ")
            : "Не удалось распознать прокси. Поддерживаются ip:port:user:pass, socks5://, http://, vless://, vmess://, trojan://, ss:// и URL подписок."
        );
        return null;
      }

      if (parseWarnings.length > 0 || parseErrors.length > 0) {
        const notices = [
          ...parseWarnings,
          ...parseErrors.map((e) => `Часть записей отклонена: ${e}`),
        ];
        setWarning(notices.join(" • "));
      }
      return collected;
    }

    const cleanHost = stripIpv6Brackets(host);
    const portNum = Number(port.trim());
    if (!cleanHost || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      setError("Укажите корректный хост (IP/домен) и порт от 1 до 65535");
      return null;
    }

    if ((protocol === "vless" || protocol === "vmess") && !uuid.trim()) {
      setError(`Для ${protocolLabel(protocol)} укажите UUID`);
      return null;
    }
    if ((protocol === "trojan" || protocol === "shadowsocks") && !password.trim()) {
      setError(`Для ${protocolLabel(protocol)} укажите пароль`);
      return null;
    }

    const nextUsername = username.trim() || undefined;
    const nextPassword = password || undefined;
    const nextUuid = uuid.trim() || undefined;
    const nextMethod = method.trim() || undefined;
    const nextSni = sni.trim() || undefined;
    const nextFp = fingerprint.trim() || undefined;
    const nextFlow = flow.trim() || undefined;
    const nextPbk = publicKey.trim() || undefined;
    const nextSid = shortId.trim() || undefined;
    const nextPath = path.trim() || undefined;
    const nextHostHeader = hostHeader.trim() || undefined;

    const sameEndpoint =
      initial != null &&
      initial.protocol === protocol &&
      initial.host === cleanHost &&
      initial.port === portNum &&
      (initial.username || undefined) === nextUsername &&
      (initial.password || undefined) === nextPassword &&
      (initial.uuid || undefined) === nextUuid;

    return [
      {
        // Fields without a form control (ALPN, insecure) survive credential/endpoint edits.
        ...(sameEndpoint
          ? initial
          : initial?.protocol === protocol
            ? { alpn: initial.alpn, insecure: initial.insecure }
            : {}),
        id: initial?.id ?? (crypto.randomUUID?.() || `px-${Date.now()}`),
        name: name.trim() || `${cleanHost}:${portNum}`,
        protocol,
        host: cleanHost,
        port: portNum,
        username: protocol === "socks5" || protocol === "http" ? nextUsername : undefined,
        password:
          protocol === "socks5" ||
          protocol === "http" ||
          protocol === "trojan" ||
          protocol === "shadowsocks"
            ? nextPassword
            : undefined,
        uuid: protocol === "vless" || protocol === "vmess" ? nextUuid : undefined,
        method:
          protocol === "shadowsocks"
            ? nextMethod || "aes-256-gcm"
            : protocol === "vmess"
              ? nextMethod || "auto"
              : undefined,
        security:
          protocol === "vless" || protocol === "vmess" || protocol === "trojan" || protocol === "http"
            ? security
            : undefined,
        sni: security !== "none" ? nextSni : undefined,
        fingerprint:
          security !== "none" ? (protocol === "http" ? initial?.fingerprint : nextFp) : undefined,
        flow: protocol === "vless" ? nextFlow : undefined,
        publicKey:
          (protocol === "vless" || protocol === "trojan") && security === "reality"
            ? nextPbk
            : undefined,
        shortId:
          (protocol === "vless" || protocol === "trojan") && security === "reality"
            ? nextSid
            : undefined,
        transport:
          protocol === "vless" || protocol === "vmess" || protocol === "trojan"
            ? transport
            : undefined,
        path: transport !== "tcp" ? nextPath : undefined,
        hostHeader: transport === "ws" || transport === "http" ? nextHostHeader : undefined,
      },
    ];
  };

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (cancelledRef.current) return;
      if (text) {
        setRawInput(text);
        setError(null);
        setWarning(null);
      }
    } catch {
      if (cancelledRef.current) return;
      setError("Не удалось прочитать буфер обмена — вставьте через Ctrl+V");
    }
  };

  const handleTest = async () => {
    const items = await resolveDraftItems();
    if (cancelledRef.current || !items || items.length === 0) return;

    setTesting(true);
    setTestNotice(null);
    try {
      const target = items[0];
      const res = await testProxyConnection(target);
      if (cancelledRef.current) return;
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
      if (cancelledRef.current) return;
      setTestNotice({ ok: false, text: String(err) });
    } finally {
      if (!cancelledRef.current) {
        setTesting(false);
      }
    }
  };

  const handleProtocolChange = (next: ProxyProtocol) => {
    setProtocol(next);
    // Reality is only offered for VLESS / Trojan: don't keep it as a hidden value elsewhere.
    if (security === "reality" && next !== "vless" && next !== "trojan") {
      setSecurity("tls");
    }
    if (!initial) {
      if (next === "socks5") {
        setPort("1080");
        setSecurity("none");
      } else if (next === "http") {
        setPort("8080");
        setSecurity("none");
      } else if (next === "vless") {
        setPort("443");
        setSecurity("reality");
      } else if (next === "trojan") {
        setPort("443");
        setSecurity("tls");
      } else if (next === "vmess") {
        setPort("443");
        setSecurity("tls");
        setMethod("auto");
      } else if (next === "shadowsocks") {
        setPort("8388");
        setSecurity("none");
        setMethod("aes-256-gcm");
      }
    }
  };

  const liveError =
    mode === "string" &&
    stringPreview.itemCount === 0 &&
    stringPreview.subCount === 0 &&
    stringPreview.errors.length > 0
      ? stringPreview.errors.join(" • ")
      : null;

  const liveWarning =
    mode === "string" &&
    (stringPreview.warnings.length > 0 ||
      ((stringPreview.itemCount > 0 || stringPreview.subCount > 0) &&
        stringPreview.errors.length > 0))
      ? [
          ...stringPreview.warnings,
          ...stringPreview.errors.map((e) => `Часть записей отклонена: ${e}`),
        ].join(" • ")
      : null;

  const displayedError = error ?? liveError;
  const displayedWarning = warning ?? liveWarning;

  return (
    <AnimatedModal
      open={open}
      onClose={() => {
        cancelledRef.current = true;
        onClose();
      }}
      maxWidthClass="max-w-[460px]"
    >
      {(requestClose) => {
        const handleClose = () => {
          cancelledRef.current = true;
          requestClose();
        };

        const handleSave = async () => {
          const items = await resolveDraftItems();
          if (cancelledRef.current || !items) return;
          onSave(items, isEdit);
          requestClose();
        };

        return (
          <div className="p-6 max-h-[84vh] flex flex-col">
            {/* Header */}
            <div className="flex items-center justify-between mb-4 shrink-0">
              <h2 className="font-display text-[16px] font-semibold">
                {isEdit ? "Редактировать сервер" : "Добавить сервер"}
              </h2>
              <button
                type="button"
                onClick={handleClose}
                aria-label="Закрыть"
                title="Закрыть"
                className="pill-control w-9 h-9 flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Shlak-style segmented pill tabs */}
            {!isEdit && (
              <div className="mb-4 shrink-0">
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
                      setWarning(null);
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
                      setWarning(null);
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
            <div key={mode} className="animate-tab-enter overflow-y-auto -mx-3 px-3 py-1.5 flex-1 min-h-0">
              {mode === "string" ? (
                <div className="flex flex-col gap-3">
                  <div className="relative">
                    <textarea
                      rows={4}
                      value={rawInput}
                      onChange={(e) => {
                        setRawInput(e.target.value);
                        if (error) setError(null);
                        if (warning) setWarning(null);
                      }}
                      placeholder={
                        "Вставьте ссылку, прокси или подписку:\nvless://  vmess://  trojan://  ss://  socks5://\nip:port:user:pass  •  https://..."
                      }
                      style={{ scrollbarWidth: "none" }}
                      className="shlak-input w-full rounded-[24px] px-4 py-3 text-[12.5px] leading-relaxed font-mono resize-none [&::-webkit-scrollbar]:hidden"
                    />
                    {detectedBadge && (
                      <span
                        style={{
                          backgroundColor: "var(--accent-soft)",
                          color: "var(--accent)",
                          borderTop: "1px solid var(--border-accent)",
                        }}
                        className="absolute right-3 bottom-3 px-2.5 py-0.5 rounded-full text-[11px] font-num font-bold animate-chip-pop"
                      >
                        {detectedBadge}
                      </span>
                    )}
                  </div>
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
                <div className="flex flex-col gap-2.5 pb-1">
                  {/* Protocol selector */}
                  <div className="flex items-center justify-between gap-3 px-1">
                    <span className="text-[12.5px] font-semibold text-[var(--text-secondary)]">
                      Протокол
                    </span>
                    <GlassDropdown
                      value={protocol}
                      options={PROTOCOL_OPTIONS}
                      onChange={handleProtocolChange}
                    />
                  </div>

                  <div>
                    <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                      Название
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Например, Germany #1"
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
                        placeholder="443"
                        className="shlak-input w-full h-[40px] rounded-full px-3 text-center text-[13px] font-num font-bold"
                      />
                    </div>
                  </div>

                  {/* Auth fields per protocol */}
                  {(protocol === "socks5" || protocol === "http") && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                          Логин (опц.)
                        </label>
                        <input
                          type="text"
                          value={username}
                          onChange={(e) => setUsername(e.target.value)}
                          placeholder="Логин"
                          className="shlak-input w-full h-[40px] rounded-full px-4 text-[13px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                          Пароль (опц.)
                        </label>
                        <div className="relative">
                          <input
                            type={showPass ? "text" : "password"}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="Пароль"
                            className="shlak-input w-full h-[40px] rounded-full pl-4 pr-10 text-[13px]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPass((v) => !v)}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            {showPass ? (
                              <EyeOffIcon className="w-3.5 h-3.5" />
                            ) : (
                              <EyeIcon className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {protocol === "http" && (
                    <div className="flex items-center justify-between gap-3 px-1">
                      <span className="text-[12.5px] font-semibold text-[var(--text-secondary)]">
                        Защита
                      </span>
                      <GlassDropdown
                        value={security}
                        options={SECURITY_OPTIONS.filter((o) => o.value !== "reality")}
                        onChange={setSecurity}
                      />
                    </div>
                  )}

                  {(protocol === "vless" || protocol === "vmess") && (
                    <div>
                      <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                        UUID
                      </label>
                      <input
                        type="text"
                        value={uuid}
                        onChange={(e) => setUuid(e.target.value)}
                        placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                        className="shlak-input w-full h-[40px] rounded-full px-4 text-[12.5px] font-mono"
                      />
                    </div>
                  )}

                  {protocol === "shadowsocks" && (
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                          Метод шифрования
                        </label>
                        <input
                          type="text"
                          value={method}
                          onChange={(e) => setMethod(e.target.value)}
                          placeholder="aes-256-gcm"
                          className="shlak-input w-full h-[40px] rounded-full px-4 text-[12.5px] font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                          Пароль
                        </label>
                        <div className="relative">
                          <input
                            type={showPass ? "text" : "password"}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="Пароль"
                            className="shlak-input w-full h-[40px] rounded-full pl-4 pr-10 text-[13px]"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPass((v) => !v)}
                            aria-label={showPass ? "Скрыть пароль" : "Показать пароль"}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            {showPass ? (
                              <EyeOffIcon className="w-3.5 h-3.5" />
                            ) : (
                              <EyeIcon className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {protocol === "trojan" && (
                    <div>
                      <label className="block text-[11.5px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                        Пароль Trojan
                      </label>
                      <div className="relative">
                        <input
                          type={showPass ? "text" : "password"}
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="Пароль"
                          className="shlak-input w-full h-[40px] rounded-full pl-4 pr-10 text-[13px]"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPass((v) => !v)}
                          aria-label={showPass ? "Скрыть пароль" : "Показать пароль"}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {showPass ? (
                            <EyeOffIcon className="w-3.5 h-3.5" />
                          ) : (
                            <EyeIcon className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* TLS / Reality & Transport for VLESS / VMess / Trojan */}
                  {(protocol === "vless" || protocol === "vmess" || protocol === "trojan") && (
                    <>
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <div className="flex items-center justify-between gap-2 px-1">
                          <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                            Защита
                          </span>
                          <GlassDropdown
                            value={security}
                            options={
                              protocol === "vless" || protocol === "trojan"
                                ? SECURITY_OPTIONS
                                : SECURITY_OPTIONS.filter((o) => o.value !== "reality")
                            }
                            onChange={setSecurity}
                          />
                        </div>
                        <div className="flex items-center justify-between gap-2 px-1">
                          <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                            Транспорт
                          </span>
                          <GlassDropdown
                            value={transport}
                            options={TRANSPORT_OPTIONS}
                            onChange={setTransport}
                          />
                        </div>
                      </div>

                      {security !== "none" && (
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                              SNI
                            </label>
                            <input
                              type="text"
                              value={sni}
                              onChange={(e) => setSni(e.target.value)}
                              placeholder="www.microsoft.com"
                              className="shlak-input w-full h-[38px] rounded-full px-3.5 text-[12.5px] font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                              uTLS Fingerprint
                            </label>
                            <input
                              type="text"
                              value={fingerprint}
                              onChange={(e) => setFingerprint(e.target.value)}
                              placeholder="chrome"
                              className="shlak-input w-full h-[38px] rounded-full px-3.5 text-[12.5px] font-mono"
                            />
                          </div>
                        </div>
                      )}

                      {(protocol === "vless" || protocol === "trojan") && security === "reality" && (
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                              Public Key (pbk)
                            </label>
                            <input
                              type="text"
                              value={publicKey}
                              onChange={(e) => setPublicKey(e.target.value)}
                              placeholder="Reality public key"
                              className="shlak-input w-full h-[38px] rounded-full px-3.5 text-[12px] font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                              {protocol === "vless" ? "Short ID (sid) / Flow" : "Short ID (sid)"}
                            </label>
                            <div
                              className={`grid gap-1.5 ${
                                protocol === "vless" ? "grid-cols-2" : "grid-cols-1"
                              }`}
                            >
                              <input
                                type="text"
                                value={shortId}
                                onChange={(e) => setShortId(e.target.value)}
                                placeholder="sid"
                                className="shlak-input w-full h-[38px] rounded-full px-3 text-[12px] font-mono"
                              />
                              {protocol === "vless" && (
                                <input
                                  type="text"
                                  value={flow}
                                  onChange={(e) => setFlow(e.target.value)}
                                  placeholder="vision"
                                  className="shlak-input w-full h-[38px] rounded-full px-3 text-[12px] font-mono"
                                />
                              )}
                            </div>
                          </div>
                        </div>
                      )}

                      {transport !== "tcp" && (
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                              {transport === "grpc" ? "Service Name" : "Path"}
                            </label>
                            <input
                              type="text"
                              value={path}
                              onChange={(e) => setPath(e.target.value)}
                              placeholder={transport === "grpc" ? "grpc" : "/ws"}
                              className="shlak-input w-full h-[38px] rounded-full px-3.5 text-[12.5px] font-mono"
                            />
                          </div>
                          {transport !== "grpc" && (
                            <div>
                              <label className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1 ml-2">
                                Host Header
                              </label>
                              <input
                                type="text"
                                value={hostHeader}
                                onChange={(e) => setHostHeader(e.target.value)}
                                placeholder="example.com"
                                className="shlak-input w-full h-[38px] rounded-full px-3.5 text-[12.5px] font-mono"
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {displayedWarning && (
              <div
                style={{
                  backgroundColor: "var(--warn-soft)",
                  borderTop: "2px solid var(--warn-border)",
                  color: "var(--warn)",
                }}
                className="mt-3 shrink-0 animate-chip-pop rounded-[20px] px-4 py-2.5 text-[12.5px] font-medium text-center"
              >
                {displayedWarning}
              </div>
            )}
            {displayedError && (
              <div
                style={{
                  backgroundColor: "var(--danger-soft)",
                  borderTop: "2px solid var(--danger-border-top)",
                  color: "var(--danger)",
                }}
                className="mt-3 shrink-0 animate-chip-pop rounded-[20px] px-4 py-2.5 text-[12.5px] font-medium text-center"
              >
                {displayedError}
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
                className="mt-3 shrink-0 animate-chip-pop rounded-[20px] px-4 py-2.5 text-[12.5px] font-medium text-center"
              >
                {testNotice.text}
              </div>
            )}

            {/* Action buttons */}
            <div className="grid grid-cols-2 gap-2.5 mt-4 shrink-0">
              <button
                type="button"
                disabled={testing || busySub}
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
                disabled={busySub}
                onClick={() => void handleSave()}
                className="pill-primary h-[42px] flex items-center justify-center gap-2 text-[14px] font-semibold cursor-pointer"
              >
                {busySub && <SpinnerIcon className="w-4 h-4 animate-orbit text-white" />}
                {busySub ? "Загрузка..." : "Сохранить"}
              </button>
            </div>
          </div>
        );
      }}
    </AnimatedModal>
  );
}
