import test from "node:test";
import assert from "node:assert/strict";
import { convertText } from "../src/modules/conversion/api.ts";
import { buildNodeProxyTestProfile as profile } from "../src/core/engine/profile.ts";
import { buildLossyConversionLog } from "../src/modules/export/domain/lossy-log.ts";
import { selectProfileTarget, targetSemantics } from "../src/shared/model/target-semantics.ts";

const uuid = "11111111-1111-4111-8111-111111111111";
const endpoint = { server: "fixture.example", port: 443, name: "sample" };
const vless = { type: "vless", uuid, tls: true };
const encryption = `mlkem768x25519plus.native.1rtt.${Buffer.alloc(32, 7).toString("base64url")}`;
const realityKey = Buffer.alloc(32, 5).toString("base64url");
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
  assert.equal(box.profile.proxy.type, "vless");
  assert.equal(box.profile.proxy.tfo, false);
  assert.equal(box.profile.proxy["packet-encoding"], "xudp");

  assert.equal(new URL(items[1].uri).searchParams.get("headerType"), "http");
  const camouflage = profile(items[1].node);
  assert.equal(camouflage.profile.proxy.network, "http");
  assert.equal(camouflage.profile.proxy["http-opts"].method, "GET");

  const grpc = profile(items[2].node);
  assert.equal(grpc.profile.proxy["grpc-opts"]["grpc-service-name"], "endpoint");
  assert.equal(profile(items[3].node).profile.proxy.password, "test");

  const vmess = profile(items[4].node);
  assert.equal(vmess.generator, "submorph");
  assert.equal(vmess.profile.proxy.udp, false);
  assert.equal(field(vmess, "udp").target, "mihomo");
  assert.equal(field(vmess, "udp").category, "represented");

  const log = buildLossyConversionLog(items.map(i => ({...i.node, node:i.node, conversionStatus:i.status,
    conversionDiagnostics:i.diagnostics})), { scope: "all" });
  assert.deepEqual(log.summary.unencodedFields, ["udp"]);
  assert.equal(log.nodes[0].diagnostics[0].category, "semantic_loss");
  assert.equal(log.nodes[0].diagnostics[0].target, "uri");
});

test("active Mihomo features, unsupported fields and opaque parameters stay distinct", () => {
  const smux = one({ ...vless, smux: { ...disabled.smux, enabled: true } });
  assert.equal(smux.status, "lossy");
  assert.equal(profile(smux.node).profile.proxy.smux.enabled, true);

  const brutal = one({ ...vless, "brutal-opts": { ...disabled["brutal-opts"], enabled: true } });
  assert.equal(profile(brutal.node).profile, undefined);
  assert.match(profile(brutal.node).error, /smux|Brutal/i);

  const nondefault = one({ ...vless, tfo: true, network: "grpc", "grpc-opts": { "grpc-mode": "multi" }, vendor: 7 });
  assert.equal(nondefault.status, "lossy");
  assert.equal(field(nondefault, "vendor").category, "unsupported");
  assert.equal(profile(nondefault.node).profile, undefined);
  assert.match(profile(nondefault.node).error, /multiMode/i);

  const opaque = one({ ...vless, vendor: 7 });
  const opaqueProfile = profile(opaque.node);
  assert.equal(opaqueProfile.profile.proxy.vendor, 7);
  assert.ok(opaqueProfile.diagnostics.some(d => d.code === "core_unmapped" && d.target === "mihomo"));

  const post = one({ ...vless, network: "http", "http-opts": { method: "POST" } });
  assert.equal(post.status, "lossy");
  assert.equal(profile(post.node).profile.proxy["http-opts"].method, "POST");
});

test("auth aliases never overwrite conflicts or expose credentials", () => {
  const hy = { type: "hysteria2", auth: "synthetic-secret" };
  const only = one(hy);
  assert.equal(profile(only.node).profile.proxy.password, hy.auth);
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

test("IR export and Mihomo rendering are independent, region does not affect identity", () => {
  const result = convert({ ...vless, region:"A" }, { ...vless, region:"B" });
  assert.equal(result.nodes.length, 1);
  const node = structuredClone(result.nodes[0]);
  node.submorph.uri = null;
  const box = profile(node);
  assert.equal(box.generator, "submorph");
  assert.equal(box.profile.proxy.type, "vless");
  assert.equal(box.profile.proxy.uuid, uuid);
  assert.equal(JSON.stringify(box.profile).includes("region"), false);

  const item = one({ ...vless, udp:false });
  assert.equal(item.status, "lossy");
  const udp = profile(item.node);
  assert.equal(udp.profile.proxy.udp, false);
  assert.equal(field(item, "udp").target, "uri");
  assert.equal(new URL(item.uri).searchParams.has("packetEncoding"), false);

  const custom = profile(one({ ...vless, vendor: 42 }).node);
  assert.ok(custom.diagnostics.some(d => d.target === "mihomo" && d.field === "vendor" && d.category === "unsupported"));
  assert.equal(custom.profile.proxy.vendor, 42);
  assert.equal(one({ ...vless, xudp:false }).uri, null);
  assert.equal(profile(one({ ...vless, xudp:false }).node).profile, undefined);
  assert.equal(one({ ...vless, xudp:true, "packet-encoding":"packetaddr" }).status, "invalid");

  const packet = one({ ...vless, "packet-encoding":"packetaddr" });
  assert.equal(new URL(packet.uri).searchParams.get("packetEncoding"), "packetaddr");
  assert.equal(profile(packet.node).profile.proxy["packet-encoding"], "packetaddr");
});

test("sing-box outbound networks and HTTP camouflage map to Mihomo test profiles", () => {
  const row = {type:"vmess", tag:"a", server:"fixture.example", server_port:443, uuid,
    transport:{type:"http",method:"GET",path:"/path"}};
  const convertNetwork = network => convertText(JSON.stringify({outbounds:[{...row,network}]})).encoded[0];
  const tcp = convertNetwork("tcp");
  const tcpProfile = profile(tcp.node);
  const config = tcpProfile.profile.proxy;
  assert.equal(config.network, "http");
  assert.equal(config["http-opts"].method, "GET");
  assert.equal(config.udp, false);
  assert.equal(field(tcpProfile,"udp").category, "represented");

  const udp = convertNetwork("udp");
  assert.equal(udp.status, "lossy");
  assert.equal(profile(udp.node).profile, undefined);
});

test("VLESS capabilities follow Mihomo v1.19.36", () => {
  const item = row => one({ ...vless, ...row });
  const decision = (row, field) =>
    targetSemantics(item(row).node, "mihomo").find(entry => entry.field === field)?.category;
  const target = row => selectProfileTarget(item(row).node).target;

  for (const row of [
    {}, { "packet-encoding": "packetaddr" }, { udp: false }, { "skip-cert-verify": true },
    { fragment: true }, { "client-fingerprint": "chrome_psk" },
    { network: "h2", "h2-opts": { host: ["cdn.example"], path: "/h2" } }, { network: "quic" },
    { network: "http", "http-opts": { method: "GET", path: ["/"] } },
    { network: "xhttp", "xhttp-opts": { path: "/x" } },
    { encryption },
    { flow: "xtls-rprx-vision-udp443" },
    { network: "grpc", "grpc-opts": { authority: "grpc.example" } },
    { network: "grpc", "grpc-opts": { "grpc-mode": "multi" } },
    { "reality-opts": { "public-key": realityKey, "spider-x": "/probe" } },
    { "reality-opts": { "public-key": realityKey, "support-x25519mlkem768": true } },
    { "client-fingerprint": "randomizednoalpn" },
    { network: "http", "http-opts": { path: ["/a", "/b"] } },
  ]) assert.equal(target(row), "mihomo");

  assert.equal(decision({ network: "xhttp", "xhttp-opts": { path: "/x" } }, "xhttp"), "represented");
  assert.equal(decision({ encryption }, "encryption"), "represented");
  assert.equal(decision({ flow: "xtls-rprx-vision-udp443" }, "flow"), "semantic_loss");
  assert.equal(decision({ udp: false }, "udp"), "represented");
  assert.equal(decision({ "skip-cert-verify": true }, "skip-cert-verify"), "represented");
  assert.equal(decision({ fragment: true }, "fragment"), "semantic_loss");
  assert.equal(decision({ network: "quic" }, "quic"), "semantic_loss");
  assert.equal(decision({ "reality-opts": { "public-key": realityKey, "spider-x": "/probe" } }, "reality-opts.spider-x"), "semantic_loss");
  assert.equal(decision({ "reality-opts": { "public-key": realityKey, "support-x25519mlkem768": false } }, "reality-opts.support-x25519mlkem768"), "represented");
  assert.equal(decision({ "client-fingerprint": "randomizednoalpn" }, "client-fingerprint"), "semantic_loss");
  assert.equal(decision({ network: "http", "http-opts": { method: "GET", path: ["/a", "/b"] } }, "http-opts"), "represented");

  const supported = profile(item({ network: "xhttp", "xhttp-opts": { path: "/x" }, encryption }).node);
  assert.equal(supported.profile.proxy.network, "xhttp");
  assert.equal(supported.profile.proxy.encryption, encryption);

  const conflict = profile(item({ network: "quic" }).node);
  assert.equal(conflict.profile, undefined);
  assert.match(conflict.error, /QUIC/i);
  assert.equal(conflict.diagnostics[0].target, "mihomo");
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
