import assert from "node:assert/strict";
import test from "node:test";
import { parse_fragment } from "#submorph";
import { convertText, convertSourcesAsync, detectSubscriptionInput, encodeProxyNode } from "../src/modules/conversion/api.ts";
import { buildLossyConversionLog } from "../src/modules/export/domain/lossy-log.ts";

const id = "11111111-1111-4111-8111-111111111111";
const link = "trojan://p%40ss%23word@[2001:db8::1]:443#sample";

test("the packaged submorph module drives paste, nested subscriptions and rename after worker transfer", async () => {
  const base64 = text => Buffer.from(text).toString("base64");
  const input = detectSubscriptionInput(base64(base64("[demo](" + link + ")\nhttps://sub.example/list?t=1")));
  assert.deepEqual(input.urls, ["https://sub.example/list?t=1"]);
  assert.deepEqual(input.local, [link]);
  const result = await convertSourcesAsync([{ sourceId: "paste", content: input.local.join("\n") }]);
  const [node] = structuredClone(result.nodes);
  const parsed = JSON.parse(parse_fragment(link, 1, 4096));
  assert.deepEqual(node.submorph.proxy, parsed.nodes[0].proxy);
  const name = "新名字 #1";
  const renamed = encodeProxyNode({ ...node, name });
  assert.equal(renamed.uri, parsed.nodes[0].uri.split("?")[0] + "?security=tls#" + encodeURIComponent(name));
  assert.equal(renamed.status, "complete");
  const [again] = convertText(renamed.uri).nodes;
  assert.equal(again.name, name);
  assert.equal(again.settings.password, "p@ss#word");
  assert.equal(again.server, "2001:db8::1");
});

test("submorph handles the native formats, multiple accounts and generated links", () => {
  const documents = [
    ["proxies:\n  - {type: socks5, name: local, server: a.example, port: 1080}", 1],
    [JSON.stringify({ outbounds: [{ type: "vless", server: "v.example", server_port: 443, uuid: id }] }), 1],
    [JSON.stringify({ outbounds: [{ protocol: "vless", settings: { vnext: [
      { address: "x.example", port: 443, users: [{ id }, { id: id.replace(/^1/, "2") }] },
    ] } }] }), 2],
    [link + " socks4a://s.example:1080#second", 2],
  ];
  for (const [content, count] of documents) {
    const result = convertText(content);
    assert.equal(result.uris.length, count);
    if (content.includes("server_port") || content.startsWith("proxies:")) assert.ok(result.nodes[0].submorph);
    if (content.includes("vnext")) {
      assert.deepEqual(result.nodes.map(n => [n.name, n.sources[0].location]), [
        ["outbound-1 (1)", "fragment[0]/outbounds[0]"],
        ["outbound-1 (2)", "fragment[0]/outbounds[1]"],
      ]);
      assert.deepEqual(result.nodes.map(n => n.settings.uuid), [id, id.replace(/^1/, "2")]);
    }
    assert.equal(convertText(result.uris.join("\n")).nodes.length, count);
  }
});

test("submorph never exports a dependency as an independent proxy or exposes IR in the loss log", () => {
  const result = convertText("proxies:\n  - {name: a, type: socks5, server: a.example, port: 1080}\n  - {name: b, type: socks5, server: b.example, port: 1080, dialer-proxy: a}");
  assert.equal(result.encoded[1].status, "unsupported");
  assert.equal(result.encoded[1].uri, null);
  const [item] = convertText("trojan://private-fixture@a.example:443?vendor=extra").encoded;
  assert.ok(item.node.submorph);
  assert.equal(item.status, "lossy");
  const log = buildLossyConversionLog([{ ...item.node, node: item.node, uri: item.uri, conversionStatus: item.status,
    conversionDiagnostics: item.diagnostics }], { scope: "all", generatedAt: "2026-01-01T00:00:00Z" });
  assert.doesNotMatch(JSON.stringify(log), /submorph|private-fixture/);
});

test("the extension codec is limited to affected rows", () => {
  const mixed = convertText("proxies:\n  - {name: standard, type: socks5, server: s.example, port: 1080}\n  - {name: extended, type: ss, server: x.example, port: 1234, cipher: aes-128-gcm, password: pw, udp-over-tcp: true}");
  assert.ok(mixed.nodes[0].submorph);
  assert.equal(mixed.encoded[0].diagnostics.some(d => d.code === "desktop_compatibility"), false);
  assert.ok(mixed.encoded[1].diagnostics.some(d => d.code === "desktop_compatibility"));
  assert.equal(new URL(mixed.uris[1]).searchParams.get("udp_over_tcp"), "1");
});

test("pre-migration IDs, source paths and share defaults", () => {
  const fixtures = [
    [link, "8cb52cec", "uri[0]", link.replace("#", "?security=tls#")],
    ["proxies:\n  - {type: socks5, name: local, server: a.example, port: 1080}", "02b63ff3", "proxies[0]", "socks5://a.example:1080#local"],
    [JSON.stringify({outbounds: [{type:"vless", server:"v.example", server_port:443, uuid:id}]}),
      "cfbb3adc", "outbounds[0]", `vless://${id}@v.example:443?security=none&packetEncoding=xudp&type=tcp#outbound-1`],
  ];
  for (const [source, expectedId, location, uri] of fixtures) {
    const result = convertText(source);
    assert.equal(result.nodes[0].id, expectedId);
    assert.equal(result.nodes[0].sources[0].location, "fragment[0]/" + location);
    assert.deepEqual(result.uris, [uri]);
    assert.ok(result.nodes[0].submorph.uri);
  }
});

test("native links retain TLS, REALITY and transports across sources", async () => {
  for (const query of ["type=ws&security=tls&host=a.com&path=%2Fa", "security=reality&pbk=key&sid=aa&type=grpc&serviceName=foo"]) {
    const content = `vless://${id}@x.com:443?${query}#demo`;
    const result = await convertSourcesAsync(["first","second"].map(sourceId => ({sourceId, content})));
    assert.equal(result.nodes.length, 1);
    assert.deepEqual(result.nodes[0].sources.map(s => s.sourceId), ["first","second"]);
    assert.ok(result.nodes[0].submorph.uri);
    const url = new URL(result.uris[0]);
    for (const [k,v] of new URLSearchParams(query)) assert.equal(url.searchParams.get(k), v);
  }
});

test("no policy crosses the bridge and limits and chains fail closed", () => {
  const outbound = {type:"trojan", tag:"sample", server:"a.example", server_port:443, password:"test"};
  const source = JSON.stringify({outbounds:[outbound], dns:{servers:["policy.example"]}, route:{final:"policy.example"}});
  assert.doesNotMatch(JSON.stringify(convertText(source).nodes), /policy.example/);
  const yaml = "proxies:\n  - {name: local, type: socks5, server: a.example, port: 1080}\n" +
    "dns: {nameserver: [policy.example]}\nrules: ['MATCH,DIRECT']\ntun: {enable: true}\n" +
    "proxy-groups: [{name: policy.example, type: select, proxies: [local]}]";
  const parsed = JSON.parse(parse_fragment(yaml, 10, 4096));
  assert.deepEqual(parsed.nodes[0].proxy, {name:"local", type:"socks5", server:"a.example", port:1080});
  assert.doesNotMatch(JSON.stringify(parsed), /policy.example|MATCH|tun|dns/);
  assert.equal(JSON.parse(parse_fragment(source, 1, 4)).error, "resource_limit");
  const chain = convertText(JSON.stringify({outbounds:[{...outbound, detour:"relay"}]}));
  assert.equal(chain.encoded[0].status, "unsupported");
  assert.deepEqual(chain.uris, []);
  const unknown = convertText("proxies:\n - {type: unknown, name: x, server: a.example, port: 443}");
  assert.ok(unknown.diagnostics.some(d => d.code === "unsupported_protocol"));
  assert.deepEqual(unknown.uris, []);
});

test("SOCKS authentication survives native Base64 and desktop userinfo", () => {
  for (const auth of ["am9lOnBAc3M", "joe:p%40ss"]) {
    const result = convertText(`socks5://${auth}@host.example:1080#test`);
    assert.deepEqual(result.uris, ["socks5://joe:p%40ss@host.example:1080#test"]);
    assert.deepEqual(result.nodes[0].settings, { username: "joe", password: "p@ss" });
  }
});

test("explicit plain transport and URI chains are never silently upgraded or flattened", () => {
  const plain = convertText("trojan://pwd@x.example:443?security=none#plain");
  assert.equal(plain.nodes[0].settings.tls, false);
  assert.equal(new URL(plain.uris[0]).searchParams.get("security"), "none");
  assert.equal(convertText(`vless://${id}@x.example:443?detour=x#demo`).encoded[0].status, "unsupported");
});
