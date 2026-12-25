import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { convertText } from "../src/modules/conversion/api.ts";
import { assessNodeTestReadiness } from "../src/modules/testing/api.ts";

const uuid = "11111111-1111-1111-1111-111111111111";
const xray = fileURLToPath(new URL("../core-build/xray.exe", import.meta.url));
const hasXray = process.platform === "win32" && existsSync(xray);
const singBoxBinary = path.join(path.dirname(xray), "sing-box.exe");
const node = input => {
  const result = convertText(input, "dual-core-test");
  assert.equal(result.nodes.length, 1, JSON.stringify(result.diagnostics));
  return result.nodes[0];
};
const profile = input => assessNodeTestReadiness("url204", node(input));
const clash = options => "proxies:\n  - " + JSON.stringify({ name: "example", server: "edge.example", port: 443, ...options });
const xrayConfig = (outbound, port = 19001) => ({
  log: { loglevel: "error" },
  inbounds: [{ tag: "test-in", listen: "127.0.0.1", port, protocol: "http", settings: {} }],
  outbounds: [outbound],
});

async function checkXray(outbound) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "NodeSift-xray-check-"));
  try {
    const file = path.join(directory, "config.json");
    await writeFile(file, JSON.stringify(xrayConfig(outbound)));
    const result = spawnSync(xray, ["run", "-test", "-c", file], { encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${result.error ?? ""}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function checkSingBox(outbound) {
  const result = spawnSync(singBoxBinary, ["check", "-c", "stdin"], {
    input: JSON.stringify({ outbounds: [outbound] }),
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${result.error ?? ""}`);
}

test("all non-VLESS protocols use sing-box and VLESS prefers sing-box", () => {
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

  const xrayOnly = [
    [`vless://${uuid}@edge.example:443?security=tls&flow=xtls-rprx-vision-udp443`,
      result => assert.equal(result.profile.outbound.settings.vnext[0].users[0].flow, "xtls-rprx-vision-udp443")],
    [clash({ type: "vless", uuid, tls: true, network: "grpc", "grpc-opts": { "grpc-service-name": "svc", "grpc-mode": "multi" } }),
      result => assert.equal(result.profile.outbound.streamSettings.grpcSettings.multiMode, true)],
    [clash({ type: "vless", uuid, tls: true, network: "grpc", "grpc-opts": { "grpc-service-name": "svc", authority: "grpc.example" } }),
      result => assert.equal(result.profile.outbound.streamSettings.grpcSettings.authority, "grpc.example")],
    [`vless://${uuid}@edge.example:443?security=reality&pbk=public&spx=%2Fprobe`,
      result => assert.equal(result.profile.outbound.streamSettings.realitySettings.spiderX, "/probe")],
    [`vless://${uuid}@edge.example:443?security=reality&pbk=public&support-x25519mlkem768=true`,
      result => assert.equal(result.profile.outbound.streamSettings.realitySettings.publicKey, "public")],
    [`vless://${uuid}@edge.example:443?security=tls&fp=randomizednoalpn`,
      result => assert.equal(result.profile.outbound.streamSettings.tlsSettings.fingerprint, "randomizednoalpn")],
  ];
  for (const [input, verify] of xrayOnly) {
    const result = profile(input);
    assert.equal(result.profile.core, "xray", input);
    verify(result);
  }
});

test("VLESS retains XHTTP options and VMess XHTTP cannot fall back to Xray", () => {
  const xhttp = profile(`vless://${uuid}@edge.example:443?type=xhttp&security=tls&path=%2Fx&host=cdn.example&mode=packet-up&extra=%7B%22scMaxEachPostBytes%22%3A1000000%7D`);
  assert.equal(xhttp.profile.core, "xray");
  assert.deepEqual(xhttp.profile.outbound.streamSettings.xhttpSettings, {
    path: "/x", host: "cdn.example", mode: "packet-up", scMaxEachPostBytes: 1000000,
  });
  const encrypted = profile(`vless://${uuid}@edge.example:443?encryption=mlkem768x25519plus.native.1rtt.test`);
  assert.equal(encrypted.profile.core, "xray");
  assert.equal(encrypted.profile.outbound.settings.vnext[0].users[0].encryption, "mlkem768x25519plus.native.1rtt.test");
  const websocket = profile(`vless://${uuid}@edge.example:443?type=ws&path=%2Fsocket&ed=2048&eh=Sec-WebSocket-Protocol&encryption=mlkem768x25519plus.native.1rtt.test`);
  assert.equal(websocket.profile.core, "xray");
  assert.equal(websocket.profile.outbound.streamSettings.wsSettings.path, "/socket?ed=2048");

  const alias = profile(`vless://${uuid}@edge.example:443?type=splithttp&path=%2Fa&mode=stream-up`);
  assert.equal(alias.profile.core, "xray");
  assert.equal(alias.profile.outbound.streamSettings.xhttpSettings.path, "/a");
  assert.equal(alias.profile.outbound.streamSettings.xhttpSettings.mode, "stream-up");
  const vmess = profile(JSON.stringify({
    add: "edge.example", port: "443", id: uuid, net: "xhttp", tls: "none", path: "/legacy",
    xhttpOptions: { path: "/correct", mode: "stream-one", extra: { noSSEHeader: true } },
  }));
  assert.equal(vmess.profile, undefined);
  assert.match(vmess.reason, /sing-box.*xhttp/i);
  const native = profile(JSON.stringify({ outbounds: [{
    type: "vless", server: "edge.example", server_port: 443, uuid,
    transport: { type: "xhttp", path: "/native", mode: "stream-up" },
  }] }));
  assert.equal(native.profile.core, "xray");
  assert.equal(native.profile.outbound.streamSettings.xhttpSettings.path, "/native");
  assert.equal(native.profile.outbound.streamSettings.xhttpSettings.type, undefined);
  const xrayNative = profile(JSON.stringify({
    protocol: "vless", settings: { vnext: [{ address: "edge.example", port: 443, users: [{ id: uuid, encryption: "none" }] }] },
    streamSettings: { network: "xhttp", xhttpSettings: { path: "/native" }, security: "reality",
      realitySettings: { publicKey: "public", serverName: "example.com", spiderX: "/probe", mldsa65Verify: "verify-key" } },
  }));
  assert.equal(xrayNative.profile.core, "xray");
  assert.equal(xrayNative.profile.outbound.streamSettings.realitySettings.spiderX, "/probe");
  assert.equal(xrayNative.profile.outbound.streamSettings.realitySettings.mldsa65Verify, "verify-key");
});

test("unsupported special features are unavailable instead of silently dropped", () => {
  const cases = [
    [`vless://${uuid}@edge.example:443?type=xhttp&fragment=1`, /TLS.*fragment/],
    [`vless://${uuid}@edge.example:443?type=xhttp&security=tls&allowInsecure=1`, /证书/],
    [`vless://${uuid}@edge.example:443?type=xhttp&security=reality`, /REALITY 公钥/],
    [`vless://${uuid}@edge.example:443?type=xhttp&security=reality&pbk=key&support-x25519mlkem768=false`, /support-x25519mlkem768/],
    [`vless://${uuid}@edge.example:443?type=xhttp&xhttpOptions=%7B%22vendor%22%3A1%7D`, /XHTTP.*vendor/],
    [`vless://${uuid}@edge.example:443?type=xhttp&security=tls&packetEncoding=packetaddr`, /packetaddr/],
    [`vless://${uuid}@edge.example:443?type=xhttp&security=tls&udp=false`, /UDP/],
    [`vless://${uuid}@edge.example:443?type=xhttp&security=tls&echEnabled=true&echQueryServerName=dns.example`, /ECHConfigList/],
    [`vless://${uuid}@edge.example:443?security=tls&fragment=true&record_fragment=true`, /fragment/],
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
});

test("bundled sing-box accepts every VLESS feature it claims to support", { skip: !hasXray }, () => {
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

test("bundled cores validate VLESS fallbacks and WARP with fixed routing", { skip: !hasXray }, async () => {
  const realityKey = Buffer.alloc(32, 5).toString("base64url");
  const reality = profile(`vless://${uuid}@edge.example:443?type=xhttp&security=reality&sni=example.com&pbk=${realityKey}&sid=abcd&path=%2Fx&support-x25519mlkem768=true`);
  assert.equal(reality.profile.core, "xray");
  await checkXray(reality.profile.outbound);
  const spider = profile(`vless://${uuid}@edge.example:443?security=reality&sni=example.com&pbk=${realityKey}&sid=abcd&spx=%2Fprobe&fp=chrome`);
  assert.equal(spider.profile.core, "xray");
  await checkXray(spider.profile.outbound);
  const encryption = `mlkem768x25519plus.native.1rtt.${Buffer.alloc(32, 7).toString("base64url")}`;
  const encrypted = profile(`vless://${uuid}@edge.example:443?encryption=${encryption}`);
  assert.equal(encrypted.profile.core, "xray");
  await checkXray(encrypted.profile.outbound);
  const flow = profile(`vless://${uuid}@edge.example:443?security=tls&flow=xtls-rprx-vision-udp443`);
  assert.equal(flow.profile.core, "xray");
  await checkXray(flow.profile.outbound);
  const vmessPayload = Buffer.from(JSON.stringify({ add: "edge.example", port: 443, id: uuid, net: "xhttp", path: "/vmess", tls: "none" })).toString("base64");
  const vmess = profile(`vmess://${vmessPayload}`);
  assert.match(vmess.reason, /sing-box.*xhttp/i);
  const trojan = profile("trojan://password@edge.example:443?type=xhttp&path=%2Ftrojan&security=tls");
  assert.match(trojan.reason, /sing-box.*xhttp/i);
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

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitForPort(port, process) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (process.exitCode !== null) throw new Error(`Xray exited: ${process.exitCode}`);
    const connected = await new Promise(resolve => {
      const socket = net.connect(port, "127.0.0.1");
      socket.once("connect", () => { socket.destroy(); resolve(true); });
      socket.once("error", () => resolve(false));
    });
    if (connected) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Xray did not start");
}

test("XHTTP node carries an HTTP request through the actual bundled Xray", { skip: !hasXray, timeout: 20000 }, async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "NodeSift-xray-live-"));
  const children = [];
  const target = http.createServer((_request, response) => response.end("xhttp-proxy-ok"));
  t.after(async () => {
    await Promise.all(children.map(child => new Promise(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", resolve);
      child.kill();
    })));
    await new Promise(resolve => target.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => target.listen(0, "127.0.0.1", resolve));
  const targetPort = target.address().port;
  const serverPort = await freePort();
  const proxyPort = await freePort();
  const serverConfig = {
    log: { loglevel: "debug" },
    inbounds: [{ listen: "127.0.0.1", port: serverPort, protocol: "vless", settings: { clients: [{ id: uuid }], decryption: "none" },
      streamSettings: { network: "xhttp", xhttpSettings: { path: "/test", mode: "stream-one" } } }],
    outbounds: [{ protocol: "freedom", settings: { finalRules: [{ action: "allow", ip: ["127.0.0.1/32"] }] } }],
  };
  const result = profile(`vless://${uuid}@127.0.0.1:${serverPort}?type=xhttp&path=%2Ftest&mode=stream-one`);
  assert.equal(result.profile.core, "xray");
  const serverFile = path.join(directory, "server.json");
  const clientFile = path.join(directory, "client.json");
  await writeFile(serverFile, JSON.stringify(serverConfig));
  await writeFile(clientFile, JSON.stringify(xrayConfig(result.profile.outbound, proxyPort)));
  const logs = [];
  for (const [file, port] of [[serverFile, serverPort], [clientFile, proxyPort]]) {
    const child = spawn(xray, ["run", "-c", file], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    child.stdout.on("data", data => logs.push(data.toString()));
    child.stderr.on("data", data => logs.push(data.toString()));
    children.push(child);
    await waitForPort(port, child);
  }
  const body = await new Promise((resolve, reject) => {
    const request = http.get({ hostname: "127.0.0.1", port: proxyPort, path: `http://127.0.0.1:${targetPort}/` }, response => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { text += chunk; });
      response.on("end", () => resolve(text));
    });
    request.setTimeout(5000, () => request.destroy(new Error("proxy request timed out")));
    request.on("error", error => reject(new Error(`${error.message}\n${logs.join("")}`)));
  });
  assert.equal(body, "xhttp-proxy-ok");
});

test("bundled cores accept IR-derived HTTP, XUDP, gRPC, TCP-only and implicit TLS profiles", { skip: !hasXray }, async () => {
  const outbound = options => profile(clash({ type: "vless", uuid, ...options }));
  const http = outbound({ tls: true, tfo: false, xudp: true, network: "http", "http-opts": { method: "GET", path: ["/"] } });
  assert.equal(http.profile.core, "xray");
  await checkXray(http.profile.outbound);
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
  assert.match(vmessXhttp.reason, /sing-box.*xhttp/i);
});
