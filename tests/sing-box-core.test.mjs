import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { convertText } from "../src/modules/conversion/api.ts";
import { assessNodeTestReadiness } from "../src/modules/testing/api.ts";

const uuid = "11111111-1111-1111-1111-111111111111";
const singBoxBinary = fileURLToPath(new URL("../core-build/sing-box.exe", import.meta.url));
const hasSingBox = process.platform === "win32" && existsSync(singBoxBinary);
const node = input => {
  const result = convertText(input, "sing-box-core-test");
  assert.equal(result.nodes.length, 1, JSON.stringify(result.diagnostics));
  return result.nodes[0];
};
const profile = input => assessNodeTestReadiness("url204", node(input));
const clash = options => "proxies:\n  - " + JSON.stringify({ name: "example", server: "edge.example", port: 443, ...options });

function checkSingBox(outbound) {
  const result = spawnSync(singBoxBinary, ["check", "-c", "stdin"], {
    input: JSON.stringify({ outbounds: [outbound] }),
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${result.error ?? ""}`);
}

test("every protocol uses the bundled sing-box core", () => {
  for (const input of [
    "trojan://secret@edge.example:443",
    "naive+https://user:pass@edge.example:443",
    "ss://YWVzLTEyOC1nY206cGFzcw@edge.example:8388",
  ]) {
    assert.equal(profile(input).profile.core, "sing-box", input);
  }
  const ordinary = profile(`vless://${uuid}@edge.example:443?security=tls`);
  assert.equal(ordinary.profile.core, "sing-box");
  assert.equal(ordinary.profile.outbound.type, "vless");
  assert.equal(ordinary.profile.outbound.tls.enabled, true);

  const transports = [
    [`vless://${uuid}@edge.example:443?security=tls&type=ws&path=%2Fws`, { type: "ws", path: "/ws" }],
    [`vless://${uuid}@edge.example:443?security=tls&type=grpc&serviceName=svc`, { type: "grpc", service_name: "svc" }],
    [`vless://${uuid}@edge.example:443?security=tls&type=http&path=%2Fh2&host=cdn.example`, { type: "http", path: "/h2", host: ["cdn.example"] }],
    [`vless://${uuid}@edge.example:443?security=tls&type=quic`, { type: "quic" }],
  ];
  for (const [input, transport] of transports) {
    const result = profile(input);
    assert.equal(result.profile.core, "sing-box", input);
    assert.equal(result.profile.outbound.type, "vless", input);
    for (const [key, value] of Object.entries(transport)) {
      assert.deepEqual(result.profile.outbound.transport[key], value, `${input} ${key}`);
    }
  }

  const early = profile(`vless://${uuid}@edge.example:443?security=tls&type=ws&path=%2Fsocket&ed=2048`);
  assert.equal(early.profile.outbound.transport.max_early_data, 2048);
  assert.equal(early.profile.outbound.transport.early_data_header_name, "Sec-WebSocket-Protocol");

  const reality = profile(clash({
    type: "vless", uuid, "reality-opts": { "public-key": "public" },
  }));
  assert.equal(reality.profile.core, "sing-box");
  assert.equal(reality.profile.outbound.tls.reality.public_key, "public");
  assert.equal(reality.profile.outbound.tls.utls.fingerprint, "chrome");

  const packet = profile(clash({ type: "vless", uuid, tls: true, "packet-encoding": "packetaddr" }));
  assert.equal(packet.profile.core, "sing-box");
  assert.equal(packet.profile.outbound.packet_encoding, "packetaddr");

  const tcpOnly = profile(clash({ type: "vless", uuid, tls: true, udp: false }));
  assert.equal(tcpOnly.profile.core, "sing-box");
  assert.equal(tcpOnly.profile.outbound.network, "tcp");

  const insecure = profile(`vless://${uuid}@edge.example:443?security=tls&allowInsecure=1`);
  assert.equal(insecure.profile.core, "sing-box");
  assert.equal(insecure.profile.outbound.tls.insecure, true);

  const fragment = profile(`vless://${uuid}@edge.example:443?security=tls&fragment=true&fragment_fallback_delay=500ms`);
  assert.equal(fragment.profile.core, "sing-box");
  assert.equal(fragment.profile.outbound.tls.fragment, "segment");
  assert.equal(fragment.profile.outbound.tls.fragment_fallback_delay, "500ms");
});

test("VLESS features sing-box cannot carry are unavailable instead of silently dropped", () => {
  const cases = [
    [`vless://${uuid}@edge.example:443?type=xhttp&path=%2Fx`, /xhttp/i],
    [`vless://${uuid}@edge.example:443?type=splithttp&path=%2Fa`, /xhttp/i],
    [`vless://${uuid}@edge.example:443?encryption=mlkem768x25519plus.native.1rtt.test`, /encryption/i],
    [`vless://${uuid}@edge.example:443?security=tls&flow=xtls-rprx-vision-udp443`, /flow/],
    [clash({ type: "vless", uuid, tls: true, network: "grpc", "grpc-opts": { "grpc-service-name": "svc", "grpc-mode": "multi" } }), /multiMode/],
    [clash({ type: "vless", uuid, tls: true, network: "grpc", "grpc-opts": { "grpc-service-name": "svc", authority: "grpc.example" } }), /authority/],
    [`vless://${uuid}@edge.example:443?security=reality&pbk=public&spx=%2Fprobe`, /spiderX/],
    [`vless://${uuid}@edge.example:443?security=reality&pbk=public&support-x25519mlkem768=true`, /support-x25519mlkem768/],
    [`vless://${uuid}@edge.example:443?security=tls&fp=randomizednoalpn`, /uTLS/],
    [clash({ type: "vless", uuid, tls: true, network: "http", "http-opts": { path: ["/a", "/b"] } }), /HTTP/],
    [`vless://${uuid}@edge.example:443?security=tls&flow=unknown-flow`, /flow/],
    ["wireguard://private@edge.example:51820?publickey=public&jc=3", /WireGuard/],
    ["masque://private@edge.example:443?profile=standard&public_key=public&ip=10.0.0.2", /Cloudflare/],
    ["masque://private@edge.example:443?profile=cloudflare&public_key=public&ip=10.0.0.2&mtu=1400", /mtu/],
  ];
  for (const [input, reason] of cases) {
    const result = profile(input);
    assert.equal(result.available, false, input);
    assert.match(result.reason, reason, input);
  }
  const vmess = profile(JSON.stringify({
    add: "edge.example", port: "443", id: uuid, net: "xhttp", tls: "none", path: "/legacy",
  }));
  assert.equal(vmess.profile, undefined);
  assert.match(vmess.reason, /xhttp/i);
});

test("bundled sing-box accepts every VLESS feature it claims to support", { skip: !hasSingBox }, () => {
  const realityKey = Buffer.alloc(32, 5).toString("base64url");
  const cases = [
    `vless://${uuid}@edge.example:443?security=tls`,
    `vless://${uuid}@edge.example:443?security=tls&type=ws&path=%2Fsocket&ed=2048`,
    `vless://${uuid}@edge.example:443?security=tls&type=ws&path=%2Fsocket`,
    `vless://${uuid}@edge.example:443?security=tls&type=grpc&serviceName=svc`,
    `vless://${uuid}@edge.example:443?security=tls&type=http&path=%2Fh2&host=cdn.example`,
    `vless://${uuid}@edge.example:443?security=tls&type=quic`,
    `vless://${uuid}@edge.example:443?security=reality&pbk=${realityKey}&sid=abcd`,
    `vless://${uuid}@edge.example:443?security=tls&fragment=true&fragment_fallback_delay=500ms`,
    `vless://${uuid}@edge.example:443?security=tls&record_fragment=true`,
    `vless://${uuid}@edge.example:443?security=tls&allowInsecure=1`,
    `vless://${uuid}@edge.example:443?security=tls&packetEncoding=packetaddr`,
    `vless://${uuid}@edge.example:443?security=tls&echEnabled=true&echConfigList=AEj%2BDQBEAQAgACDy`,
    `vless://${uuid}@edge.example:443?security=tls&minVersion=1.2&maxVersion=1.3`,
    `vless://${uuid}@edge.example:443?security=tls&fp=chrome_psk`,
  ];
  for (const input of cases) {
    const result = profile(input);
    assert.equal(result.profile?.core, "sing-box", `${input}: ${result.reason ?? ""}`);
    checkSingBox(result.profile.outbound);
  }
  const pin = profile(clash({
    type: "vless", uuid, tls: true, fingerprint: Buffer.alloc(32, 1).toString("hex"),
  }));
  assert.equal(pin.profile.core, "sing-box");
  checkSingBox(pin.profile.outbound);
});

test("bundled sing-box validates WARP with fixed routing", { skip: !hasSingBox }, () => {
  const keys = generateKeyPairSync("ec", {
    namedCurve: "prime256v1", privateKeyEncoding: { type: "pkcs8", format: "der" },
    publicKeyEncoding: { type: "spki", format: "der" },
  });
  const masque = profile(`masque://${encodeURIComponent(keys.privateKey.toString("base64"))}@edge.example:443?profile=cloudflare&public_key=${encodeURIComponent(keys.publicKey.toString("base64"))}&ip=10.0.0.2`);
  assert.equal(masque.profile.core, "sing-box");
  assert.equal(masque.profile.endpoint.type, "masque-client");
  assert.deepEqual(masque.profile.endpoint.address, ["10.0.0.2/32"]);
  assert.match(masque.profile.endpoint.tls.client_key, /BEGIN PRIVATE KEY/);
  // Rust adds the matching WARP certificate before running sing-box.
  const config = { outbounds: [
    profile("naive+https://user:pass@edge.example:443").profile.outbound,
  ] };
  const check = spawnSync(singBoxBinary, ["check", "-c", "stdin"], { input: JSON.stringify(config), encoding: "utf8", timeout: 10000 });
  assert.equal(check.status, 0, check.stdout + check.stderr);
});

test("bundled sing-box accepts IR-derived HTTP, XUDP, gRPC, TCP-only and implicit TLS profiles", { skip: !hasSingBox }, () => {
  const outbound = options => profile(clash({ type: "vless", uuid, ...options }));
  const grpc = outbound({ tls: true, network: "grpc", "grpc-opts": { "grpc-service-name": "test", "grpc-mode": "gun" } });
  assert.equal(grpc.profile.core, "sing-box");
  checkSingBox(grpc.profile.outbound);
  const h2 = outbound({ tls: true, network: "h2", "h2-opts": { host: ["cdn.example"], path: "/h2" } });
  assert.equal(h2.profile.core, "sing-box");
  assert.deepEqual(h2.profile.outbound.transport, { type: "http", path: "/h2", host: ["cdn.example"] });
  checkSingBox(h2.profile.outbound);
  const camouflage = outbound({ network: "http", "http-opts": { method: "GET", path: ["/"] } });
  assert.equal(camouflage.profile.core, "sing-box");
  assert.deepEqual(camouflage.profile.outbound.transport, { type: "http", method: "GET", path: "/" });
  checkSingBox(camouflage.profile.outbound);
  const realityKey = Buffer.alloc(32, 5).toString("base64url");
  const reality = outbound({ "reality-opts": { "public-key": realityKey, "short-id": "abcd" } });
  assert.equal(reality.profile.core, "sing-box");
  checkSingBox(reality.profile.outbound);
  const vmess = profile(clash({ type: "vmess", uuid, udp: false, network: "http", "http-opts": { method: "GET", path: ["/"] } }));
  assert.equal(vmess.profile.core, "sing-box");
  checkSingBox(vmess.profile.outbound);
  const hysteria = profile(clash({ type: "hysteria2", auth: "fixture", tls: false }));
  assert.equal(hysteria.profile.core, "sing-box");
  checkSingBox(hysteria.profile.outbound);
  const vmessXhttp = profile(clash({ type: "vmess", uuid, network: "xhttp", "xhttp-opts": { path: "/x" } }));
  assert.equal(vmessXhttp.profile, undefined);
  assert.match(vmessXhttp.reason, /xhttp/i);
});