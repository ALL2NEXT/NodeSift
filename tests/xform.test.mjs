import assert from "node:assert/strict";
import test from "node:test";
import { parse_fragment, share_node } from "#xform";
import { convertText, convertSourcesAsync, detectSubscriptionInput, encodeProxyNode } from "../src/modules/conversion/api.ts";
import { buildLossyConversionLog } from "../src/modules/export/domain/lossy-log.ts";

const id = "11111111-1111-4111-8111-111111111111";
const link = "trojan://p%40ss%23word@[2001:db8::1]:443#sample";

test("the packaged xform module drives paste, nested subscriptions and rename after worker transfer", async () => {
  const base64 = text => Buffer.from(text).toString("base64");
  const input = detectSubscriptionInput(base64(base64("[demo](" + link + ")\nhttps://sub.example/list?t=1")));
  assert.deepEqual(input.urls, ["https://sub.example/list?t=1"]);
  assert.deepEqual(input.local, [link]);
  const result = await convertSourcesAsync([{ sourceId: "paste", content: input.local.join("\n") }]);
  const [node] = structuredClone(result.nodes);
  const parsed = JSON.parse(parse_fragment(link, 1, 4096));
  assert.deepEqual(JSON.parse(node.xformIr), parsed.nodes[0]);
  const name = "新名字 #1";
  const renamed = encodeProxyNode({ ...node, name });
  assert.equal(renamed.uri, JSON.parse(share_node(node.xformIr, name)).uri);
  assert.equal(renamed.status, "complete");
  const [again] = convertText(renamed.uri).nodes;
  assert.equal(again.name, name);
  assert.equal(again.settings.password, "p@ss#word");
  assert.equal(again.server, "2001:db8::1");
});

test("xform handles the native formats, multiple accounts and generated links", () => {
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
    assert.equal(result.nodes.filter(n => n.xformIr).length, count);
    assert.equal(convertText(result.uris.join("\n")).nodes.filter(n => n.xformIr).length, count);
  }
});

test("xform never exports a dependency as an independent proxy or exposes IR in the loss log", () => {
  const result = convertText("proxies:\n  - {name: a, type: socks5, server: a.example, port: 1080}\n  - {name: b, type: socks5, server: b.example, port: 1080, dialer-proxy: a}");
  assert.equal(result.encoded[1].status, "unsupported");
  assert.equal(result.encoded[1].uri, null);
  const [item] = convertText("trojan://private-fixture@a.example:443?vendor=extra").encoded;
  assert.ok(item.node.xformIr);
  assert.equal(item.status, "lossy");
  const log = buildLossyConversionLog([{ ...item.node, node: item.node, uri: item.uri, conversionStatus: item.status,
    conversionDiagnostics: item.diagnostics }], { scope: "all", generatedAt: "2026-01-01T00:00:00Z" });
  assert.doesNotMatch(JSON.stringify(log), /xformIr|private-fixture/);
});

test("the extension codec is limited to affected rows", () => {
  const mixed = convertText("proxies:\n  - {name: standard, type: socks5, server: s.example, port: 1080}\n  - {name: extended, type: ss, server: x.example, port: 1234, cipher: aes-128-gcm, password: pw, udp-over-tcp: true}");
  assert.ok(mixed.nodes[0].xformIr);
  assert.equal(mixed.encoded[0].diagnostics.some(d => d.code === "desktop_compatibility"), false);
  assert.ok(mixed.encoded[1].diagnostics.some(d => d.code === "desktop_compatibility"));
  assert.equal(new URL(mixed.uris[1]).searchParams.get("udp_over_tcp"), "1");
});
