import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const outDir = mkdtempSync(join(tmpdir(), "sweek-parser-test-"));

async function loadParser() {
  const result = await build({
    entryPoints: [join(root, "src/utils/proxyParser.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
  });
  const outFile = join(outDir, "proxyParser.mjs");
  writeFileSync(outFile, result.outputFiles[0].text, "utf8");
  return import(pathToFileURL(outFile).href);
}

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
  } catch (err) {
    console.error(`  FAIL - ${name}`);
    throw err;
  }
}

try {
  const {
    parseSingleProxy,
    parseSingleProxyDetailed,
    parseProxyInput,
    parseProxyInputDetailed,
    isSubscriptionUrl,
    parseRuleEntries,
    stripIpv6Brackets,
    formatSpeed,
    formatBytes,
  } = await loadParser();

  console.log("Running proxyParser test suite...");

  test("stripIpv6Brackets removes brackets only when paired", () => {
    assert.equal(stripIpv6Brackets("[2001:db8::1]"), "2001:db8::1");
    assert.equal(stripIpv6Brackets("  [::1]  "), "::1");
    assert.equal(stripIpv6Brackets("1.2.3.4"), "1.2.3.4");
    assert.equal(stripIpv6Brackets("[broken"), "[broken");
  });

  test("VLESS Reality preserves '+' in pbk, flow, sni, sid, fp, insecure", () => {
    const uri =
      "vless://11111111-1111-1111-1111-111111111111@example.com:443?encryption=none&security=reality&sni=www.microsoft.com&fp=chrome&pbk=abc+def/123=&sid=01ab&flow=xtls-rprx-vision&allowInsecure=true#DE%20Reality%20100%";
    const p = parseSingleProxy(uri);
    assert.ok(p);
    assert.equal(p.protocol, "vless");
    assert.equal(p.host, "example.com");
    assert.equal(p.port, 443);
    assert.equal(p.security, "reality");
    assert.equal(p.publicKey, "abc+def/123=");
    assert.equal(p.shortId, "01ab");
    assert.equal(p.fingerprint, "chrome");
    assert.equal(p.flow, "xtls-rprx-vision");
    assert.equal(p.insecure, true);
    assert.equal(p.name, "DE Reality 100%");
  });

  test("VLESS gRPC reads serviceName and IPv6 host", () => {
    const uri =
      "vless://22222222-2222-2222-2222-222222222222@[2001:db8::5]:8443?type=grpc&security=tls&serviceName=my-grpc-svc#v6";
    const p = parseSingleProxy(uri);
    assert.ok(p);
    assert.equal(p.host, "2001:db8::5");
    assert.equal(p.port, 8443);
    assert.equal(p.transport, "grpc");
    assert.equal(p.path, "my-grpc-svc");
    assert.equal(p.name, "v6");
  });

  test("VMess decodes base64 JSON with #tag, ?query, and serviceName", () => {
    const payload = Buffer.from(
      JSON.stringify({
        add: "[2001:db8::9]",
        port: "443",
        id: "33333333-3333-3333-3333-333333333333",
        net: "grpc",
        serviceName: "vmess-svc",
        tls: "tls",
        sni: "cdn.example.com",
      }),
      "utf8"
    ).toString("base64");
    const p = parseSingleProxy(`vmess://${payload}?foo=bar#My%20VMess`);
    assert.ok(p);
    assert.equal(p.protocol, "vmess");
    assert.equal(p.host, "2001:db8::9");
    assert.equal(p.port, 443);
    assert.equal(p.transport, "grpc");
    assert.equal(p.path, "vmess-svc");
    assert.equal(p.security, "tls");
    assert.equal(p.name, "My VMess");
  });

  test("Trojan keeps colon inside password and parses allowInsecure", () => {
    const p = parseSingleProxy(
      "trojan://user:p@ss:word@edge.example.com:443?sni=edge.example.com&allowInsecure=1#TR"
    );
    assert.ok(p);
    assert.equal(p.protocol, "trojan");
    assert.equal(p.password, "user:p@ss:word");
    assert.equal(p.insecure, true);
    assert.equal(p.name, "TR");
  });

  test("Shadowsocks SIP002 handles slash before query and '?' inside password", () => {
    const userInfo = Buffer.from("aes-256-gcm:sec?ret=123", "utf8").toString("base64");
    const p = parseSingleProxy(`ss://${userInfo}@198.51.100.7:8388/?plugin=obfs#SS%20PL`);
    assert.ok(p);
    assert.equal(p.protocol, "shadowsocks");
    assert.equal(p.method, "aes-256-gcm");
    assert.equal(p.password, "sec?ret=123");
    assert.equal(p.host, "198.51.100.7");
    assert.equal(p.port, 8388);
    assert.equal(p.name, "SS PL");
  });

  test("Shadowsocks legacy base64 format parses cleanly", () => {
    const raw = Buffer.from("chacha20-ietf-poly1305:hunter2@198.51.100.8:9000", "utf8").toString(
      "base64"
    );
    const p = parseSingleProxy(`ss://${raw}#Legacy`);
    assert.ok(p);
    assert.equal(p.method, "chacha20-ietf-poly1305");
    assert.equal(p.password, "hunter2");
    assert.equal(p.host, "198.51.100.8");
    assert.equal(p.port, 9000);
  });

  test("host:port:user:pass supports '@' and ':' in password", () => {
    const p = parseSingleProxy("187.15.62.229:64113:myuser:p@ss:123:456");
    assert.ok(p);
    assert.equal(p.protocol, "socks5");
    assert.equal(p.host, "187.15.62.229");
    assert.equal(p.port, 64113);
    assert.equal(p.username, "myuser");
    assert.equal(p.password, "p@ss:123:456");

    const p2 = parseSingleProxy("187.15.62.229:64113:myuser:p@ss:123");
    assert.ok(p2);
    assert.equal(p2.host, "187.15.62.229");
    assert.equal(p2.port, 64113);
    assert.equal(p2.username, "myuser");
    assert.equal(p2.password, "p@ss:123");
  });

  test("user:pass@host:port disambiguates passwords containing digits and colons", () => {
    const p = parseSingleProxy("myuser:1234:pass@1.2.3.4:1080");
    assert.ok(p);
    assert.equal(p.protocol, "socks5");
    assert.equal(p.host, "1.2.3.4");
    assert.equal(p.port, 1080);
    assert.equal(p.username, "myuser");
    assert.equal(p.password, "1234:pass");

    const pDot = parseSingleProxy("user.name:1234:pass@1.2.3.4:1080");
    assert.ok(pDot);
    assert.equal(pDot.host, "1.2.3.4");
    assert.equal(pDot.port, 1080);
    assert.equal(pDot.username, "user.name");
    assert.equal(pDot.password, "1234:pass");

    const pV6 = parseSingleProxy("myuser:1234:pass@[2001:db8::1]:1080");
    assert.ok(pV6);
    assert.equal(pV6.host, "2001:db8::1");
    assert.equal(pV6.port, 1080);
    assert.equal(pV6.username, "myuser");
    assert.equal(pV6.password, "1234:pass");
  });

  test("Rejects unsupported transports explicitly instead of downgrading to tcp", () => {
    for (const tr of ["xhttp", "splithttp", "httpupgrade", "kcp", "mkcp", "quic"]) {
      const vless = `vless://11111111-1111-1111-1111-111111111111@example.com:443?type=${tr}&security=tls#X`;
      assert.equal(parseSingleProxy(vless), null);
      const vlessDet = parseSingleProxyDetailed(vless);
      assert.equal(vlessDet.item, null);
      assert.ok(vlessDet.error && vlessDet.error.includes(tr));

      const trojan = `trojan://secret@example.com:443?type=${tr}#T`;
      assert.equal(parseSingleProxy(trojan), null);
      const trojanDet = parseSingleProxyDetailed(trojan);
      assert.equal(trojanDet.item, null);
      assert.ok(trojanDet.error && trojanDet.error.includes(tr));

      const vmessPayload = Buffer.from(
        JSON.stringify({
          add: "example.com",
          port: 443,
          id: "33333333-3333-3333-3333-333333333333",
          net: tr,
          tls: "tls",
        }),
        "utf8"
      ).toString("base64");
      const vmessDet = parseProxyInputDetailed(`vmess://${vmessPayload}`);
      assert.equal(vmessDet.items.length, 0);
      assert.equal(vmessDet.errors.length, 1);
      assert.ok(vmessDet.errors[0].includes(tr));
    }
  });

  test("Shadowsocks ?plugin=... surfaces explicit warning in detailed parser", () => {
    const userInfo = Buffer.from("aes-256-gcm:sec?ret=123", "utf8").toString("base64");
    const res = parseProxyInputDetailed(`ss://${userInfo}@198.51.100.7:8388/?plugin=obfs#SS%20PL`);
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].name, "SS PL");
    assert.equal(res.errors.length, 0);
    assert.equal(res.warnings.length, 1);
    assert.ok(res.warnings[0].includes("obfs"));
  });

  test("IPv6 bracketed host:port:user:pass parses cleanly", () => {
    const p = parseSingleProxy("[2001:db8::10]:1080:u1:p:1#v6socks");
    assert.ok(p);
    assert.equal(p.host, "2001:db8::10");
    assert.equal(p.port, 1080);
    assert.equal(p.username, "u1");
    assert.equal(p.password, "p:1");
    assert.equal(p.name, "v6socks");
  });

  test("Rejects invalid ports (:0, :65536, non-numeric) and comments", () => {
    assert.equal(parseSingleProxy("1.2.3.4:0"), null);
    assert.equal(parseSingleProxy("1.2.3.4:65536"), null);
    assert.equal(parseSingleProxy("1.2.3.4:abc"), null);
    assert.equal(parseSingleProxy("vless://uuid@example.com:0"), null);
    assert.equal(parseSingleProxy("trojan://pass@example.com:99999"), null);
    assert.equal(parseSingleProxy("# comment"), null);
    assert.equal(parseSingleProxy("// comment"), null);
    assert.equal(parseSingleProxy("; comment"), null);
  });

  test("isSubscriptionUrl distinguishes subscriptions from HTTP proxies", () => {
    assert.equal(isSubscriptionUrl("https://sub.example.com/api/v1/client?token=abc"), true);
    assert.equal(isSubscriptionUrl("https://sub.example.com/"), true);
    assert.equal(isSubscriptionUrl("http://user:pass@1.2.3.4:8080"), false);
    assert.equal(isSubscriptionUrl("http://1.2.3.4:8080"), false);
    assert.equal(isSubscriptionUrl("https://1.2.3.4:443"), false);
    assert.equal(parseSingleProxy("https://sub.example.com/sub"), null);
  });

  test("parseProxyInput decodes multiline Base64 subscription with UTF-8 BOM", () => {
    const rawList = [
      "\uFEFF# header comment",
      "198.51.100.1:1080:u1:p1",
      "socks5://u2:p2@198.51.100.2:1081#Node2",
    ].join("\n");
    const b64 = Buffer.from(rawList, "utf8").toString("base64");
    const wrapped = `\uFEFF${b64.slice(0, 24)}\n${b64.slice(24)}`;
    const items = parseProxyInput(wrapped);
    assert.equal(items.length, 2);
    assert.equal(items[0].host, "198.51.100.1");
    assert.equal(items[1].name, "Node2");
  });

  test("parseProxyInput handles empty, garbage, and large 500-proxy list", () => {
    assert.deepEqual(parseProxyInput(""), []);
    assert.deepEqual(parseProxyInput("   \n\n# only comments\n"), []);
    assert.deepEqual(parseProxyInput("not-a-valid-proxy!!!"), []);

    const bigList = Array.from({ length: 500 }, (_, i) => `198.51.100.${(i % 250) + 1}:${10000 + i}:u${i}:p${i}`).join(
      "\n"
    );
    const items = parseProxyInput(bigList);
    assert.equal(items.length, 500);
    assert.equal(items[499].port, 10499);
  });

  test("parseRuleEntries cleans URLs, deduplicates, and preserves CIDRs", () => {
    const rules = parseRuleEntries(
      "https://Example.COM:8443/path?a=1, example.com\n192.168.1.0/24\n[2001:db8::]/32\n*."
    );
    assert.deepEqual(rules, ["example.com", "192.168.1.0/24", "2001:db8::/32"]);
  });

  test("IDN hosts in URI links become punycode", () => {
    const p = parseSingleProxy("vless://11111111-1111-1111-1111-111111111111@сайт.рф:443?security=tls");
    assert.equal(p?.host, "xn--80aswg.xn--p1ai");
  });

  test("'#' inside a password of user:pass@host:port is not a name tag", () => {
    const p = parseSingleProxy("user:pa#ss@198.51.100.3:1080#Tag");
    assert.equal(p?.password, "pa#ss");
    assert.equal(p?.host, "198.51.100.3");
    assert.equal(p?.name, "Tag");
  });

  test("v2rayN socks:// base64 credentials are decoded", () => {
    const userInfo = Buffer.from("user:p:ass", "utf8").toString("base64").replace(/=+$/, "");
    const p = parseSingleProxy(`socks://${userInfo}@198.51.100.4:1080#v2`);
    assert.equal(p?.username, "user");
    assert.equal(p?.password, "p:ass");
  });

  test("Trojan Reality keeps pbk and sid", () => {
    const p = parseSingleProxy("trojan://pw@example.com:443?security=reality&pbk=KEY&sid=01ab");
    assert.equal(p?.security, "reality");
    assert.equal(p?.publicKey, "KEY");
    assert.equal(p?.shortId, "01ab");
  });

  test("formatSpeed and formatBytes format units accurately", () => {
    assert.equal(formatSpeed(512), "512 B/s");
    assert.equal(formatSpeed(2048), "2.0 KB/s");
    assert.equal(formatSpeed(2 * 1024 * 1024), "2.00 MB/s");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(1024 * 1024 * 5), "5.0 MB");
    assert.equal(formatBytes(1024 * 1024 * 1024 * 2), "2.00 GB");
  });

  console.log(`\nAll ${passed} proxyParser tests passed!`);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
