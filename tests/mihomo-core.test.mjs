import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { convertText } from "../src/modules/conversion/api.ts";
import { assessNodeTestReadiness } from "../src/modules/testing/api.ts";

const uuid = "11111111-1111-4111-8111-111111111111";
const mihomoBinary = fileURLToPath(new URL("../core-build/mihomo.exe", import.meta.url));
const hasMihomo = process.platform === "win32" && existsSync(mihomoBinary);
const keySeed = Buffer.alloc(32, 7).toString("base64url");
const encryption = `mlkem768x25519plus.native.1rtt.${keySeed}`;
const node = input => {
  const result = convertText(input, "mihomo-core-test");
  assert.equal(result.nodes.length, 1, JSON.stringify(result.diagnostics));
  return result.nodes[0];
};
const profile = input => assessNodeTestReadiness("url204", node(input));
const clash = options => "proxies:\n  - " + JSON.stringify({ name: "example", server: "edge.example", port: 443, ...options });
const wireGuardKeys = () => ({
  privateKey: randomBytes(32).toString("base64"),
  publicKey: randomBytes(32).toString("base64"),
});

function checkMihomo(proxy) {
  assert.ok(hasMihomo, "mihomo.exe must be built before running core checks");
  const directory = mkdtempSync(join(tmpdir(), "nodesift-mihomo-"));
  try {
    const config = join(directory, "config.json");
    writeFileSync(config, JSON.stringify({
      "mixed-port": 17888,
      "allow-lan": false,
      mode: "rule",
      "log-level": "error",
      dns: { enable: false },
      proxies: [proxy],
      rules: ["MATCH,proxy"],
    }));
    const result = spawnSync(mihomoBinary, ["-t", "-d", directory, "-f", config], {
      encoding: "utf8",
      timeout: 10000,
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${result.error ?? ""}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("all modeled protocols produce Mihomo test profiles", () => {
  const wg = wireGuardKeys();
  const cases = [
    ["trojan://secret@edge.example:443#trojan", "trojan"],
    ["naive+https://user:pass@edge.example:443#naive", "naive"],
    ["ss://YWVzLTEyOC1nY206cGFzcw@edge.example:8388#ss", "ss"],
    [`vless://${uuid}@edge.example:443?security=tls#vless`, "vless"],
    ["socks5://user:pass@edge.example:1080#socks", "socks5"],
    ["hysteria2://pass@edge.example:443#hy2", "hysteria2"],
    ["anytls://pass@edge.example:443#anytls", "anytls"],
    [`tuic://${uuid}:pass@edge.example:443#tuic`, "tuic"],
    [`wireguard://${encodeURIComponent(wg.privateKey)}@edge.example:51820?publickey=${encodeURIComponent(wg.publicKey)}#wg`, "wireguard"],
  ];
  for (const [input, type] of cases) {
    const result = profile(input);
    assert.equal(result.available, true, `${input}: ${result.reason ?? ""}`);
    assert.equal(result.profile.proxy.name, "proxy");
    assert.equal(result.profile.proxy.type, type);
  }
});

test("Mihomo mapping preserves VLESS XHTTP, encryption, MLKEM, ECH and certificate-name verification", () => {
  const realityKey = Buffer.alloc(32, 5).toString("base64url");
  const cases = [
    [`vless://${uuid}@edge.example:443?security=tls#tls`, "vless"],
    [`vless://${uuid}@edge.example:443?security=tls&type=ws&path=%2Fsocket&ed=2048#ws`, "vless"],
    [`vless://${uuid}@edge.example:443?security=tls&type=grpc&serviceName=svc&mode=gun#grpc`, "vless"],
    [`vless://${uuid}@edge.example:443?security=tls&type=http&path=%2Fh2&host=cdn.example#h2`, "vless"],
    [`vless://${uuid}@edge.example:443?type=xhttp&security=tls&path=%2Fx&host=cdn.example#xhttp`, "vless"],
    [`vless://${uuid}@edge.example:443?security=tls&encryption=${encryption}#encrypted`, "vless"],
    [`vless://${uuid}@edge.example:443?security=reality&pbk=${realityKey}&sid=abcd&support-x25519mlkem768=true#reality`, "vless"],
    [`vless://${uuid}@edge.example:443?security=tls&verifyPeerCertByName=edge.example#verify`, "vless"],
    [`vless://${uuid}@edge.example:443?security=tls&echEnabled=true&echConfigList=AEj%2BDQBEAQAgACDy#ech`, "vless"],
    [`vless://${uuid}@edge.example:443?security=tls&packetEncoding=packetaddr#packet`, "vless"],
    [`vless://${uuid}@edge.example:443?security=tls&fp=chrome_psk&allowInsecure=1#fingerprint`, "vless"],
    [clash({
      type: "vless", uuid, tls: true, network: "http",
      "http-opts": { method: "GET", path: ["/a", "/b"], headers: { Host: ["a.example", "b.example"] } },
    }), "vless"],
    [clash({ type: "vless", uuid, tls: true, udp: false }), "vless"],
    [clash({ type: "vless", uuid, tls: true, fingerprint: Buffer.alloc(32, 1).toString("hex") }), "vless"],
  ];
  for (const [input, type] of cases) {
    const result = profile(input);
    assert.equal(result.available, true, `${input}: ${result.reason ?? ""}`);
    assert.equal(result.profile.proxy.type, type);
    if (!hasMihomo) continue;
    checkMihomo(result.profile.proxy);
  }
  const xhttp = profile(`vless://${uuid}@edge.example:443?type=xhttp&security=tls&path=%2Fx#x`);
  assert.equal(xhttp.profile.proxy.network, "xhttp");
  assert.equal(xhttp.profile.proxy["xhttp-opts"].path, "/x");
  const encrypted = profile(`vless://${uuid}@edge.example:443?security=tls&encryption=${encryption}#e`);
  assert.equal(encrypted.profile.proxy.encryption, encryption);
  const mlkem = profile(`vless://${uuid}@edge.example:443?security=reality&pbk=${realityKey}&sid=abcd&support-x25519mlkem768=true#r`);
  assert.equal(mlkem.profile.proxy["reality-opts"]["support-x25519mlkem768"], true);
});

test("Mihomo capabilities reject unsupported fields instead of silently dropping them", () => {
  const wg = wireGuardKeys();
  const cases = [
    [clash({ type: "vless", uuid, tls: true, network: "quic" }), /QUIC/i],
    [`vless://${uuid}@edge.example:443?security=tls&flow=xtls-rprx-vision-udp443#flow`, /flow|UDP\/443/i],
    [clash({ type: "vless", uuid, tls: true, network: "grpc", "grpc-opts": { "grpc-service-name": "svc", "grpc-mode": "multi" } }), /multiMode/i],
    [clash({ type: "vless", uuid, tls: true, network: "grpc", "grpc-opts": { "grpc-service-name": "svc", authority: "grpc.example" } }), /authority/i],
    [`vless://${uuid}@edge.example:443?security=reality&pbk=public&spx=%2Fprobe#spider`, /spiderX/i],
    [clash({ type: "vless", uuid, tls: true, "reality-opts": { "public-key": "public", mldsa65Verify: "verify" } }), /mldsa65Verify/i],
    [clash({ type: "vless", uuid, tls: true, "reality-opts": { "public-key": "public", key_share: "key" } }), /key_share/i],
    [`vless://${uuid}@edge.example:443?security=tls&fp=randomizednoalpn#fp`, /uTLS/i],
    [clash({ type: "vless", uuid, tls: true, fragment: true }), /fragment/i],
    [clash({ type: "vless", uuid, tls: true, record_fragment: true }), /fragment/i],
    [clash({ type: "vless", uuid, tls: true, "tls-min-version": "1.2" }), /TLS|版本/i],
    [clash({ type: "vless", uuid, tls: true, certificate_public_key_sha256: "AAAA" }), /公钥|fingerprint/i],
    [clash({ type: "vmess", uuid, network: "xhttp", "xhttp-opts": { path: "/x" } }), /XHTTP/i],
    [clash({ type: "trojan", password: "secret", network: "xhttp", "xhttp-opts": { path: "/x" } }), /XHTTP/i],
    [`wireguard://${encodeURIComponent(wg.privateKey)}@edge.example:51820?publickey=${encodeURIComponent(wg.publicKey)}&ip=dns#wg`, /WireGuard|隧道地址/i],
    [`wireguard://${encodeURIComponent(wg.privateKey)}@edge.example:51820?publickey=${encodeURIComponent(wg.publicKey)}&id=abc#wg`, /\bid\b|Amnezia/i],
    ["masque://private@edge.example:443?profile=standard&public_key=public&ip=10.0.0.2#masque", /Cloudflare/i],
    ["socks4a://s.example:1080#socks4", /SOCKS4/i],
  ];
  for (const [input, reason] of cases) {
    const result = profile(input);
    assert.equal(result.available, false, input);
    assert.match(result.reason, reason, input);
  }
  for (const input of [clash({ type: "vmess", uuid, network: "quic" }), clash({ type: "trojan", password: "secret", network: "quic" })]) {
    assert.equal(profile(input).available, false, input);
  }
});

test("WARP MASQUE and AmneziaWG profiles load in bundled Mihomo", () => {
  const pair = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "der" },
    publicKeyEncoding: { type: "spki", format: "der" },
  });
  const masque = profile(`masque://${encodeURIComponent(pair.privateKey.toString("base64"))}@edge.example:443?profile=cloudflare&public_key=${encodeURIComponent(pair.publicKey.toString("base64"))}&ip=10.0.0.2#warp`);
  assert.equal(masque.available, true, masque.reason);
  assert.equal(masque.profile.proxy.type, "masque");
  assert.equal(masque.profile.proxy.network, "h2");
  assert.doesNotMatch(masque.profile.proxy["private-key"], /^MIG/);
  if (hasMihomo) checkMihomo(masque.profile.proxy);

  const wg = wireGuardKeys();
  const amnezia = profile(`wireguard://${encodeURIComponent(wg.privateKey)}@edge.example:51820?publickey=${encodeURIComponent(wg.publicKey)}&jc=3&jmin=10&jmax=20&s1=1&h1=100#amnezia`);
  assert.equal(amnezia.available, true, amnezia.reason);
  assert.deepEqual(amnezia.profile.proxy["amnezia-wg-option"], { jc: 3, jmin: 10, jmax: 20, s1: 1, h1: "100" });
  assert.equal(amnezia.profile.proxy.ip, "10.0.0.2/32");
  if (hasMihomo) checkMihomo(amnezia.profile.proxy);
});

test("expanded native protocols remain testable through Mihomo", () => {
  const input = "proxies:\n" + [
    { name: "ssr", type: "ssr", server: "ssr.example", port: 443, cipher: "aes-256-cfb", password: "pass", protocol: "origin", obfs: "plain" },
    { name: "snell", type: "snell", server: "snell.example", port: 443, psk: "snell-shared-secret", version: 4 },
    { name: "mieru", type: "mieru", server: "mieru.example", port: 443, username: "user", password: "pass", transport: "TCP" },
    { name: "ssh", type: "ssh", server: "ssh.example", port: 22, username: "root", password: "pass" },
    { name: "http", type: "http", server: "http.example", port: 8080, username: "user", password: "pass" },
  ].map(row => "  - " + JSON.stringify(row)).join("\n");
  const result = convertText(input, "expanded-protocols");
  assert.deepEqual(result.nodes.map(item => item.protocol), ["ssr", "snell", "mieru", "ssh", "http"]);
  for (const item of result.nodes) {
    const readiness = assessNodeTestReadiness("url204", item);
    assert.equal(readiness.available, true, `${item.protocol}: ${readiness.reason ?? ""}`);
    if (hasMihomo) checkMihomo(readiness.profile.proxy);
  }
});
