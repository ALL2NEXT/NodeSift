import test from "node:test";
import assert from "node:assert/strict";
import { convertText } from "../src/modules/conversion/api.ts";
import { buildNodeProxyTestProfile as profile } from "../src/core/engine/profile.ts";
import { buildLossyConversionLog } from "../src/modules/export/domain/lossy-log.ts";
import { selectProfileTarget, targetSemantics } from "../src/shared/model/target-semantics.ts";

const uuid = "11111111-1111-4111-8111-111111111111";
const endpoint = { server: "fixture.example", port: 443, name: "sample" };
const vless = { type: "vless", uuid, tls: true };
function convert(...rows) {
  const result = convertText("proxies:\n" + rows.map(row => "  - " + JSON.stringify({ ...endpoint, ...row })).join("\n"));
  assert.ok(result.nodes.length);
  return result;
}
function one(row) { return convert(row).encoded[0]; }
function field(item, name) { return item.fieldCompatibility.find(f => f.field === name); }

// Field names and non-secret defaults from the 2026-12-25 loss report.
// Endpoints, names, IDs and credentials are synthetic.
const disabled = {
  "brutal-opts": { enabled: false, up: "1000 Mbps", down: "1000 Mbps" },
  smux: { enabled: false, "max-connections": 8, "min-streams": 16, "only-tcp": false,
    padding: false, protocol: "h2mux", statistic: true },
};

test("all 18 reported fields are classified by target and activation", () => {
  const items = [
    one({ ...vless, region: "XX", tfo: false, xudp: true, ...disabled }),
    one({ ...vless, network: "http", "http-opts": { method: "GET", path: ["/a"] } }),
    one({ ...vless, network: "grpc", "grpc-opts": { "grpc-mode": "gun", "grpc-service-name": "endpoint" } }),
    one({ type: "hysteria2", auth: "test", password: "test", tls: false }),
    one({ type: "vmess", uuid, udp: false }),
  ];
  const expected = {
    region: "metadata", tfo: "default", xudp: "represented", tls: "represented", auth: "represented",
    "http-opts.method": "default", "grpc-opts.grpc-mode": "default", udp: "semantic_loss",
  };
  for (const [group, options] of Object.entries(disabled)) {
    for (const key of Object.keys(options)) expected[group + "." + key] = "disabled";
  }
  assert.equal(Object.keys(expected).length, 18);
  for (const [key, category] of Object.entries(expected)) {
    const record = field(key === "tls" ? items[3] : items.find(i => field(i, key)), key);
    assert.equal(record.target, "uri");
    assert.equal(record.category, category, key);
  }
  assert.deepEqual(items.map(i => i.status), ["complete","complete","complete","complete","lossy"]);
  assert.deepEqual(items.flatMap(i => i.diagnostics.filter(d => d.severity === "warning").map(d => d.field)), ["udp"]);
  assert.equal(items[0].node.metadata.region, "XX");
  assert.equal(items[0].node.settings.region, undefined);
  assert.equal(items[0].node.submorph.proxy.region, undefined);
  assert.equal(items[0].node.submorph.uriIssues.some(d => d.field === "tfo"), true);
  assert.equal(new URL(items[0].uri).searchParams.get("packetEncoding"), "xudp");
  const box = profile(items[0].node);
  assert.equal(box.profile.core, "sing-box");
  assert.equal(box.profile.outbound.tcp_fast_open, false);
  assert.equal(box.profile.outbound.packet_encoding, "xudp");
  assert.equal(new URL(items[1].uri).searchParams.get("headerType"), "http");
  const camouflage = profile(items[1].node);
  assert.equal(camouflage.profile.core, "xray");
  assert.equal(camouflage.profile.outbound.streamSettings.rawSettings.header.request.method, "GET");
  const grpc = profile(items[2].node);
  assert.equal(grpc.profile.core, "sing-box");
  assert.equal(grpc.profile.outbound.transport.service_name, "endpoint");
  assert.equal(profile(items[3].node).profile.outbound.tls.enabled, true);
  const vmess = profile(items[4].node);
  assert.equal(vmess.generator, "submorph");
  assert.equal(vmess.profile.outbound.network, "tcp");
  assert.equal(field(vmess, "udp").target, "sing-box");
  const log = buildLossyConversionLog(items.map(i => ({...i.node, node:i.node, conversionStatus:i.status,
    conversionDiagnostics:i.diagnostics})), { scope: "all" });
  assert.deepEqual(log.summary.unencodedFields, ["udp"]);
  assert.equal(log.nodes[0].diagnostics[0].category, "semantic_loss");
  assert.equal(log.nodes[0].diagnostics[0].target, "uri");
});

test("active features, nondefaults and unknown parameters still produce diagnostics", () => {
  for (const root of Object.keys(disabled)) {
    const item = one({ ...vless, [root]: { ...disabled[root], enabled: true } });
    assert.equal(item.status, "lossy");
    assert.equal(profile(item.node).profile, undefined);
  }
  const nondefault = one({ ...vless, tfo: true, network: "grpc", "grpc-opts": { "grpc-mode": "multi" }, vendor: 7 });
  assert.equal(nondefault.status, "lossy");
  assert.equal(field(nondefault, "vendor").category, "unsupported");
  const stream = profile(nondefault.node).profile.outbound.streamSettings;
  assert.equal(stream.sockopt.tcpFastOpen, true);
  assert.equal(stream.grpcSettings.multiMode, true);
  const post = one({ ...vless, network: "http", "http-opts": { method: "POST" } });
  assert.equal(post.status, "lossy");
  assert.equal(profile(post.node).profile.outbound.streamSettings.rawSettings.header.request.method, "POST");
});

test("auth aliases never overwrite conflicts or expose credentials", () => {
  const hy = { type: "hysteria2", auth: "synthetic-secret" };
  const only = one(hy);
  assert.equal(profile(only.node).profile.outbound.password, hy.auth);
  assert.equal(new URL(only.uri).username, hy.auth);
  const conflict = one({ ...hy, password: "other-secret" });
  assert.equal(conflict.status, "invalid");
  assert.equal(conflict.uri, null);
  assert.equal(profile(conflict.node).profile, undefined);
  assert.doesNotMatch(JSON.stringify([conflict.diagnostics,profile(conflict.node).diagnostics]), /secret/);
  const explicit = convertText(JSON.stringify({outbounds:[{type:"hysteria2", server:"fixture.example", server_port:443,
    password:"synthetic", tls:{enabled:false}}]})).encoded[0];
  assert.equal(explicit.status, "invalid");
  assert.equal(profile(explicit.node).profile, undefined);
});

test("IR export and core rendering are independent, region does not affect identity", () => {
  const result = convert({ ...vless, region:"A" }, { ...vless, region:"B" });
  assert.equal(result.nodes.length, 1);
  const node = structuredClone(result.nodes[0]);
  node.submorph.uri = null;
  const box = profile(node);
  assert.equal(box.generator, "submorph");
  assert.equal(box.profile.core, "sing-box");
  assert.equal(box.profile.outbound.type, "vless");
  assert.equal(box.profile.outbound.uuid, uuid);
  assert.equal(JSON.stringify(box.profile).includes("region"), false);
  const item = one({ ...vless, udp:false });
  assert.equal(item.status, "lossy");
  const udp = profile(item.node);
  assert.equal(udp.profile.core, "sing-box");
  assert.equal(udp.profile.outbound.network, "tcp");
  assert.equal(field(item, "udp").target, "uri");
  assert.equal(new URL(item.uri).searchParams.has("packetEncoding"), false);
  const custom = profile(one({ ...vless, vendor: 42 }).node);
  assert.ok(custom.diagnostics.some(d => d.target === "sing-box" && d.field === "vendor" && d.category === "unsupported"));
  assert.equal(custom.profile.outbound.vendor, undefined);
  assert.equal(one({ ...vless, xudp:false }).uri, null);
  assert.equal(one({ ...vless, xudp:true, "packet-encoding":"packetaddr" }).status, "invalid");
  const packet = one({ ...vless, "packet-encoding":"packetaddr" });
  assert.equal(new URL(packet.uri).searchParams.get("packetEncoding"), "packetaddr");
  const packetProfile = profile(packet.node);
  assert.equal(packetProfile.profile.core, "sing-box");
  assert.equal(packetProfile.profile.outbound.packet_encoding, "packetaddr");
});

test("sing-box distinguishes outbound networks from transport and explicitly sets GET", () => {
  const row = {type:"vmess", tag:"a", server:"fixture.example", server_port:443, uuid,
    transport:{type:"http",method:"GET",path:"/path"}};
  const convertNetwork = network => convertText(JSON.stringify({outbounds:[{...row,network}]})).encoded[0];
  const tcp = convertNetwork("tcp");
  const config = profile(tcp.node).profile.outbound;
  assert.equal(config.transport.method, "GET");
  assert.equal(config.network, "tcp");
  assert.equal(field(tcp,"udp").category, "semantic_loss");
  const udp = convertNetwork("udp");
  assert.equal(udp.status, "lossy");
  assert.equal(profile(udp.node).profile, undefined);
});

test("VLESS core selection follows the pinned sing-box 1.15.0-beta.4 capabilities", () => {
  const item = row => one({ ...vless, ...row });
  const decision = (row, target, field) =>
    targetSemantics(item(row).node, target).find(entry => entry.field === field)?.category;
  const target = row => selectProfileTarget(item(row).node).target;

  assert.equal(target({}), "sing-box");
  assert.equal(target({ "packet-encoding": "packetaddr" }), "sing-box");
  assert.equal(target({ udp: false }), "sing-box");
  assert.equal(target({ "skip-cert-verify": true }), "sing-box");
  assert.equal(target({ fragment: true }), "sing-box");
  assert.equal(target({ "client-fingerprint": "chrome_psk" }), "sing-box");
  assert.equal(target({ network: "h2", "h2-opts": { host: ["cdn.example"], path: "/h2" } }), "sing-box");
  assert.equal(target({ network: "quic" }), "sing-box");
  assert.equal(target({ network: "http", "http-opts": { method: "GET", path: ["/"] } }), "xray");

  assert.equal(target({ network: "xhttp", "xhttp-opts": { path: "/x" } }), "xray");
  assert.equal(target({ encryption: "mlkem768x25519plus.native.1rtt.key" }), "xray");
  assert.equal(target({ flow: "xtls-rprx-vision-udp443" }), "xray");
  assert.equal(target({ network: "grpc", "grpc-opts": { authority: "grpc.example" } }), "xray");
  assert.equal(target({ network: "grpc", "grpc-opts": { "grpc-mode": "multi" } }), "xray");
  assert.equal(target({ "reality-opts": { "public-key": "public", "spider-x": "/probe" } }), "xray");
  assert.equal(target({ "reality-opts": { "public-key": "public", "support-x25519mlkem768": true } }), "xray");
  assert.equal(target({ "client-fingerprint": "randomizednoalpn" }), "xray");
  assert.equal(target({ network: "http", "http-opts": { path: ["/a", "/b"] } }), "xray");

  assert.equal(decision({ network: "xhttp", "xhttp-opts": { path: "/x" } }, "sing-box", "xhttp"), "semantic_loss");
  assert.equal(decision({ network: "xhttp", "xhttp-opts": { path: "/x" } }, "xray", "xhttp"), "represented");
  assert.equal(decision({ encryption: "mlkem768x25519plus.native.1rtt.key" }, "sing-box", "encryption"), "semantic_loss");
  assert.equal(decision({ encryption: "mlkem768x25519plus.native.1rtt.key" }, "xray", "encryption"), "represented");
  assert.equal(decision({ flow: "xtls-rprx-vision-udp443" }, "sing-box", "flow"), "semantic_loss");
  assert.equal(decision({ flow: "xtls-rprx-vision-udp443" }, "xray", "flow"), "represented");
  assert.equal(decision({ "packet-encoding": "packetaddr" }, "sing-box", "packet-encoding"), undefined);
  assert.equal(decision({ "packet-encoding": "packetaddr" }, "xray", "packet-encoding"), "semantic_loss");
  assert.equal(decision({ udp: false }, "sing-box", "udp"), "represented");
  assert.equal(decision({ udp: false }, "xray", "udp"), "semantic_loss");
  assert.equal(decision({ "skip-cert-verify": true }, "sing-box", "skip-cert-verify"), "represented");
  assert.equal(decision({ "skip-cert-verify": true }, "xray", "skip-cert-verify"), "semantic_loss");
  assert.equal(decision({ fragment: true }, "sing-box", "fragment"), "represented");
  assert.equal(decision({ fragment: true }, "xray", "fragment"), "semantic_loss");
  assert.equal(decision({ "reality-opts": { "public-key": "public", "spider-x": "/probe" } }, "sing-box", "reality-opts.spider-x"), "semantic_loss");
  assert.equal(decision({ "reality-opts": { "public-key": "public", "spider-x": "/probe" } }, "xray", "reality-opts.spider-x"), "represented");
  assert.equal(decision({ "reality-opts": { "public-key": "public", "support-x25519mlkem768": false } }, "xray", "reality-opts.support-x25519mlkem768"), "semantic_loss");
  assert.equal(decision({ "client-fingerprint": "randomizednoalpn" }, "sing-box", "client-fingerprint"), "semantic_loss");
  assert.equal(decision({ "client-fingerprint": "chrome_psk" }, "xray", "client-fingerprint"), "semantic_loss");
  assert.equal(decision({ network: "http", "http-opts": { method: "GET", path: ["/"] } }, "sing-box", "http-opts"), "semantic_loss");

  const conflict = profile(item({ "skip-cert-verify": true, network: "xhttp", "xhttp-opts": { path: "/x" } }).node);
  assert.equal(conflict.profile, undefined);
  assert.match(conflict.error, /证书/);
  assert.equal(conflict.diagnostics[0].target, "xray");
});

test("weighted replay of all 16 sanitized field combinations from 7,908 rows", () => {
  const region = "XX";
  const password = "synthetic";
  const groups = [
    [15, {...vless, tfo:false}],
    [2, {type:"vmess",uuid,udp:false}],
    [135, {type:"hysteria2",password,region,tls:false}],
    // Both original credentials were redacted. The unequal case is tested separately.
    [330, {type:"hysteria2",password,auth:password,region}],
    [1602, {type:"ss",cipher:"aes-128-gcm",password,region}],
    [2139, {type:"trojan",password,region}],
    [6, {type:"wireguard","private-key":"synthetic","public-key":"synthetic",region}],
    [288, {...vless,region}],
    [819, {type:"vmess",uuid,region}],
    [2490, {...vless,region,tfo:false}],
    [54, {type:"anytls",password,region}],
    [9, {type:"socks5",region}],
    [6, {...vless,region,network:"http","http-opts":{method:"GET"}}],
    [9, {...vless,region,network:"grpc","grpc-opts":{"grpc-mode":"gun"},tfo:false}],
    [3, {...vless,region,xudp:true}],
    [1, {...vless,network:"tcp",...disabled}],
  ];
  const counts = {};
  for (const [weight, row] of groups) {
    const item = one(row);
    counts[item.status] = (counts[item.status] ?? 0) + weight;
    for (const d of item.diagnostics.filter(d => d.severity === "warning")) assert.equal(d.field, "udp");
  }
  assert.deepEqual(counts, {complete:7906, lossy:2});
});
