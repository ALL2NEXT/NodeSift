# Xform Rust Core

这个同步 Rust 库从分享链接、订阅和三种内核配置中提取代理节点，按应用提供的策略生成 sing-box、Xray-core 或 mihomo 配置。也支持常用配置子集的双向转换。库内不联网、不访问文件系统、不启动内核，也没有 CLI、异步运行时或 WASM 绑定。

## App 集成与订阅更新

App 负责下载订阅、保存节点、管理用户策略并启动内核。用 `extract_nodes` 导入外来节点，用 `ImportedNodes::build` 传入 App 自己的 `PolicyIr` 和 `BuildOptions`。以下示例忽略源文件的监听、DNS、自动测速组和默认拒绝规则，由 App 决定哪些请求直连或阻断，其他请求走选中的代理。

```rust
use xform_rust_core::*;

let input = r#"
mixed-port: 7890
dns: {enable: true, enhanced-mode: fake-ip}
proxies:
  - {name: A, type: socks5, server: example.org, port: 1080}
proxy-groups:
  - {name: auto, type: url-test, proxies: [A]}
rules:
  - MATCH,REJECT
"#;
let imported = extract_nodes(input, &ImportOptions::default())?;
assert_eq!(imported.diagnostics[0].code, DiagnosticCode::PolicyIgnored);
let selected = imported.nodes[0].id.clone();
let policy = PolicyIr::split(vec![
    Rule {
        when: Condition::Is(Match::DomainKeyword("tracker".into())),
        then: Action::Block,
    },
    Rule {
        when: Condition::Is(Match::IpCidr("192.168.0.0/16".into())),
        then: Action::Direct,
    },
], Action::Proxy(OutboundRef::Node(selected)));
let mut opts = BuildOptions::new(Kernel::SingBox);
opts.socks_port = Some(11080);
let result = imported.build(policy, &opts)?;
let config = result.output.expose();
assert!(config.contains("11080"));
assert!(!config.contains("7890") && !config.contains("fake-ip"));
# Ok::<(), xform_rust_core::Error>(())
```

- `ImportedNodes` 只携带格式、节点和诊断。订阅中的 DNS、规则、代理组、外部引用、入站及控制端口不会进入返回值。无内联代理节点时返回 `NoNodes`，库不会下载订阅源。节点之间的链式引用保留，依赖被排除的组或虚拟出站时返回 `InvalidReference`。
- 提取仍检查整个输入的字节数、语法、嵌套深度和重复键。被忽略的规则不占用 `max_rules`。未知节点协议、无效引用、重复节点标识和循环依赖会使导入失败。未知节点字段保留在 `extras`，生成前需处理对应告警。
- 每次导入会分配批次内的临时 ID。更新订阅时请先检查导入结果，再按应用的持久化 ID 更新节点和引用。节点顺序可能变化，不能用上次的 `node-1` 直接指代同一服务。导入失败时建议保留上一次可用的节点。
- 对已存储的节点，使用 `Profile { nodes, policy: Some(policy), ..Profile::default() }` 配合 `validate`、`build`。应用管理的 DNS 和手选组放在 `PolicyIr`，入站由 `BuildOptions` 配置。完整配置迁移继续使用 `parse` 和 `convert`。

## 直接使用 App 模板

仓库提供 [examples/app-policy.json](examples/app-policy.json)。示例启用本机 `127.0.0.1:17890` 混合端口，拒绝含 tracker 的域名，内网域名及指定私网网段直连，其余流量经 `node-1`。真实应用应按本次选择设置 `final_action`，避免订阅重排后选错出口。模板须由应用管理，不能直接采用订阅中的同名设置。

```rust
use xform_rust_core::*;

let source = "socks5://example.org:1080";
let input = r#"{
  "policy": {"final_action":{"Proxy":{"Node":"node-1"}}},
  "runtime":{"mixed_port":17890,"log_level":"warn"}
}"#;
let limits = Limits::default();
let template = AppTemplate::parse_json(input, &limits)?;
let imported = extract_nodes(source, &ImportOptions::default())?;
let built = template.build(imported, Target::stable(Kernel::Mihomo), limits)?;
assert!(built.output.expose().contains("mixed-port"));
# Ok::<(), xform_rust_core::Error>(())
```

模板复用 `PolicyIr` 的 JSON 结构。以下可选设置位于 `runtime`，也可以通过 Rust 设置 `BuildOptions.runtime`。默认不监听、不注入 DNS、不启用 TUN。

| 字段 | 用法及边界 |
| --- | --- |
| `mixed_port` | 同一回环端口提供 SOCKS5 与 HTTP CONNECT，不能同时配置独立 SOCKS 或 HTTP 端口。Xray 使用[内建 HTTP 识别的 SOCKS 入站](https://github.com/XTLS/Xray-core/blob/676eaf66f8f05d4d558ee7a74b4736623d3feeb9/proxy/socks/server.go)。 |
| `log_level` | 取值为 `off`、`error`、`warn`、`info`、`debug`。内核日志由 App 保管，建议禁用调试日志。 |
| `dns` | 例如 `{"server":"127.0.0.1:5353","transport":"udp"}`。单个 IP 和端口，IPv6 使用方括号。`https` 通过 DoH 的 `/dns-query` 查询，服务端证书需匹配该 IP。解析器直连，Xray 为内置 DNS 添加专用直连规则，直连出站使用 ForceIP。此设置不接管系统 DNS，也不保证远端代理使用相同解析器。仅 mihomo 可加 `"fake_ip":true`，App 须配合接管合成地址。与 `policy.dns` 互斥。 |
| `tun` | 例如 `{"name":"xform0","mtu":1500}`。名称限 1–15 个 ASCII 字母、数字、连字符或下划线，MTU 范围为 1280–9000。只生成配置，默认不自动添加系统路由，sing-box 使用 `172.19.0.1/30`，需避免子网冲突。宿主负责设备、路由、DNS 接管和防回环。 |

Android 端仍需宿主实现 Rust 调用边界、VpnService 授权和内核生命周期管理。请按具体内核接入设备，例如 [Xray 移动端 TUN](https://xtls.github.io/en/config/inbounds/tun.html) 需要 App 传入已有的文件描述符。本库不提供 Android SDK 或 VPN 服务。

### 代理组与规则优先级

`Group.strategy` 默认 `"Select"`。以下 JSON 片段可作为模板 `policy.groups` 中的一个成员，最终出口用 `{"Proxy":{"Group":"auto"}}` 引用。探测由实际运行的内核发起，请使用自己批准的 HTTPS 地址。

```json
{
  "id": "auto",
  "strategy": {"UrlTest": {"url":"https://example.org/check","interval_seconds":300,"tolerance_ms":50}},
  "members": [{"Node":"node-1"},{"Node":"node-2"}]
}
```

- sing-box 和 mihomo 支持手选与自动测速。sing-box 的测速间隔限制为 1–600 秒，容差须大于零。mihomo 还支持 `Fallback` 和轮询 `LoadBalance`，二者只需 `url` 与 `interval_seconds`。
- Xray 不生成上述动态组。App 可显式调用 `select_group(&mut profile, &group_id, &member)` 将一组固定到已有成员，重写链式拨号、其他组、规则和最终出口，失败时保留原配置。切换目标前仍须处理所有其他不支持的组。
- `PolicyIr::merge_rules` 可选择 `RulePriority::IncomingFirst` 或 `ExistingFirst`。批内顺序保持不变，冲突时先命中的规则生效，最终动作不变。合并后用 `validate` 或 `build` 校验引用和资源限制。

## 混合输入和分享导出

`import_batch` 适合粘贴文本和订阅响应正文。它接受一份原生文档，或按行混排的链接、Markdown 链接与 Base64 片段。可解开多层标准或 URL 安全 Base64，包括编码过的 YAML 和 JSON。保留节点顺序和重复项。默认严格处理，`BestEffort` 允许跳过无效链接和可独立排除的原生节点。错误行号从 1 开始，节点索引从 0 开始。资源超限、存在歧义的引用和循环引用会阻止整批导入。没有可用节点或订阅地址时返回错误。

```rust
use xform_rust_core::*;

let options = BatchOptions {
    mode: ImportMode::BestEffort,
    http: HttpInputPolicy::Subscription,
    ..Default::default()
};
let input = "[A](socks5://proxy.example:1080#A)\nbad://x.example:123\nhttps://sub.example/list";
let batch = import_batch(input, &options)?;
assert_eq!((batch.nodes.len(), batch.rejected, batch.subscriptions.len()), (1, 1, 1));

let info = SubscriptionInfo::parse("upload=10; download=20; total=100; expire=0")?;
assert_eq!(info.remaining_bytes(), Some(70));
let output = export_subscription(&batch.nodes, SubscriptionEncoding::Base64);
assert_eq!(output.reports[0].status, ExportStatus::Complete);
assert!(output.content.is_some());

let list = export_nodes(&batch.nodes, &BuildOptions::new(Kernel::SingBox))?;
assert_eq!(extract_nodes(list.output.expose(), &ImportOptions::default())?.nodes.len(), 1);
# Ok::<(), xform_rust_core::Error>(())
```

- HTTP(S) 有两种用途。`import_batch` 默认返回 `AmbiguousHttp` 诊断。选 `Subscription` 收集待审核的地址，选 `ProxyNode` 解析为代理。原有 `parse` 和 `extract_nodes` 继续按代理处理。App 负责地址审核、下载、重定向、超时、缓存和刷新。建议对下载的正文单独调用解析接口，避免自动跟随正文中的新地址。
- `SubscriptionInfo::parse` 接受 `Subscription-Userinfo` 响应头的值。流量按字节记录，到期时间按 Unix 秒原样保存，缺失值和零分别保留。重复字段、非法数字或溢出会报错。缺少任一流量计数时无法计算剩余量。
- `export_uri` 导出单条链接。`export_subscription` 支持 `UriLines`、`Base64` 和不带填充的 `Base64Url`。每个输入对应一份报告，`Complete` 表示在本库重新解析后连接指纹与名称一致，`Lossy` 表示省略了显式 UDP 开关或隔离的扩展。两类都会进入正文。请在发布前检查诊断。有链式依赖等无法表达的组合标为 `Unsupported`，字段不合法标为 `Invalid`。后两类不进入正文，全部失败时正文为 `None`。链接、订阅地址及正文均用 `Secret` 包装。
- `export_nodes` 生成仅含 `proxies` 或 `outbounds` 的文档。沿用目标内核、生成模式和资源限制，忽略监听及运行参数，无需指定默认出口。保留可用名称，重名或保留名可能改用生成的标签，实际映射见 `outbound_tags`。需要可启动配置时使用 `build`。
- 节点提取支持单个出站、出站数组、sing-box 和 Xray 的 YAML 子集。Xray 多服务器和多用户会拆为独立节点，原标签被其他节点引用时拒绝拆分。完整策略转换仍只接受单服务器单用户。
- 批量入口默认最多处理 10,000 个片段和 4 层 Base64 包装，包装深度硬上限为 16。各层解码后的字节数累计受 `limits.max_decoded_bytes` 限制。较大订阅可由宿主显式调整 `BatchOptions` 和 `Limits`。

## 分享链接转换

单节点自动作为默认出口。默认不启用入站，下面显式开启本机 SOCKS5 端口。

```rust
use xform_rust_core::*;

let mut opts = BuildOptions::new(Kernel::Mihomo);
opts.socks_port = Some(1080);
let built = convert("socks5://example.org:2080#Demo", &opts)?;
let config = built.output.expose(); // 明文，交由调用方保管
assert!(config.contains("MATCH,proxy-1"));
# Ok::<(), xform_rust_core::Error>(())
```

多节点可以先去重，再设置策略。

```rust
use xform_rust_core::*;

let input = "https://EXAMPLE.org:443#First\nhttps://example.org#Second";
let Parsed { mut profile, diagnostics, .. } = parse(input, None)?;
assert!(diagnostics.is_empty());
let removed = deduplicate(&mut profile)?;
assert_eq!(removed.len(), 1);
rename_nodes(&mut profile, |n| format!("Demo / {}", n.name))?;
assert_eq!(profile.nodes[0].name, "Demo / First");
profile.policy = Some(PolicyIr::split(
    vec![Rule {
        when: Condition::Is(Match::DomainSuffix("blocked.example".into())),
        then: Action::Block,
    }],
    Action::Proxy(OutboundRef::Node(profile.nodes[0].id.clone())),
));
let result = build(&profile, &BuildOptions::new(Kernel::Xray))?;
assert_eq!(result.outbound_tags.len(), 1);
# Ok::<(), xform_rust_core::Error>(())
```

## 内核配置导入与转换

例如，把 mihomo YAML 转成 Xray JSON，再检查输出能否被重新识别。

```rust
use xform_rust_core::*;

let input = "proxies:
  - {name: exit, type: socks5, server: example.org, port: 1080}
rules:
  - MATCH,exit";
let opts = BuildOptions::new(Kernel::Xray);
let xray = convert(input, &opts)?;
let imported = parse(xray.output.expose(), None)?;
assert_eq!(imported.format, Format::Xray);
assert_eq!(imported.profile.nodes[0].port, 1080);
# Ok::<(), xform_rust_core::Error>(())
```

| 输入 | 解析范围 |
| --- | --- |
| sing-box JSON | 带 `type` 的出站、`route.rules`、`route.final`、手选组及下表列出的本地策略。 |
| Xray JSON | 带 `protocol` 的出站，支持平铺设置或单服务器、单用户的 `vnext`、`servers`。首个出站作为默认出口。读取 `routing.rules` 中的 `full:` 和 `domain:` 条件。 |
| mihomo YAML / JSON | `proxies`、手选组、顺序域名规则和末尾 `MATCH`。仅提供节点列表时按订阅处理，多节点请指定默认出口。YAML 使用单文档、映射和序列子集，拒绝锚点、别名、合并键和显式标签。 |

导入时解析名称引用并检查循环引用。内核入站、日志、控制端口等已识别的运行设置会产生 `RuntimeIgnored` 告警，生成时由调用方重新指定入站。未知节点扩展会保存在脱敏的 `extras` 中并告警，生成器拒绝输出带有这类扩展的节点。无法表达的顶层配置或策略会使转换失败。建议先用 `parse` 和 `validate` 检查诊断，尤其是需要保留 DNS、规则集或订阅引用时。

## 订阅和节点处理

`parse` 和 `extract_nodes` 支持单行或多行 URI、标准或 URL 安全的 Base64 订阅，可有填充、换行或 UTF-8 BOM。这两个入口只解包一层订阅。解析保持顺序、跳过空行，任一非空行无效时整体失败。错误路径 `lines[3]` 表示物理第 3 行，`node_index` 从 0 开始。未知查询参数按键排序后保存在 `Extras` 中并告警。显式关闭证书校验会产生 `VerificationDisabled` 告警。

| 链接 | 已实现的解析范围 |
| --- | --- |
| VLESS、VMess | [Xray 分享提案](https://github.com/XTLS/Xray-core/discussions/716) 的常用 UUID 形式，以及 [v2rayN VMess Base64 JSON](https://github.com/2dust/v2rayN/wiki/Description-of-VMess-share-link)。保留加密参数、Flow、常见传输选项。 |
| Shadowsocks | [SIP002](https://shadowsocks.org/doc/sip002.html) 的明文转义或 Base64 用户信息、插件字符串、旧式整段 Base64。 |
| Hysteria 2、hy2 | [官方 URI](https://v2.hysteria.network/docs/developers/URI-Scheme/) 的单端口形式、认证、混淆、SNI、证书固定及 ECH 参数。 |
| Trojan、Hysteria、TUIC v5、AnyTLS、SOCKS5、HTTP、HTTPS | 参照 [mihomo 固定版本转换代码](https://github.com/MetaCubeX/mihomo/blob/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0/common/convert/converter.go) 实现常用字段。SOCKS5 使用 `socks` 或 `socks5`，HTTP 和 SOCKS5 可带明文转义或 Base64 用户名密码对。 |
| SOCKS4、SOCKS4a、NaiveProxy、WireGuard、MASQUE | 支持常用分享字段、节点导入与 URI 导出。暂未接入原生内核生成器。MASQUE 链接导出需要显式 profile 和地址，原生节点缺省 profile 按 cloudflare 读取。 |

服务器地址接受 ASCII 域名、IPv4 和带方括号的 IPv6。HTTP 默认 80，HTTPS、hy2、NaiveProxy 和 MASQUE 默认 443，其余要求显式端口。TCP/RAW、WebSocket、HTTP、HTTPUpgrade、gRPC、XHTTP、协议内建 QUIC 及 TLS、Reality 均只做基础建模。当前不支持端口跳跃、TUIC v4、mKCP 等变体。解析不验证服务端可用性、密钥有效性、加密套件或特定内核的组合支持。

- `normalize` 规范化地址、SNI 和 UUID。未指定的选项保留为空。解析器按出现顺序分配临时 ID，持久化身份和 `SourceId` 由调用方管理。
- `fingerprint` 使用 BLAKE3 对标准化连接字段计算摘要，包含凭据、拨号引用与扩展，排除名称、ID 和来源 ID。只在副本上补充已知分享默认值。指纹仅供本次比较使用。
- `deduplicate` 保留首个节点，重写组、链式拨号、规则和最终动作的引用，返回重复节点诊断。若上游去重使下游节点等价，会再次合并。
- `filter_nodes` 拒绝产生悬空引用的操作。`rename_nodes` 只改显示名。`merge_nodes` 追加节点批次，冲突时重分配 ID，返回映射表。批内引用优先指向批内节点，其他引用在目标中解析。源策略不随节点合并。
- 去重、过滤及合并使用默认结构限制进行校验，失败保留原配置。若需保留全部来源记录，请在去重前自行记录 ID 与来源的对应关系。

## 目标配置生成

只对下表固定的六个发行版本开放生成。未知版本或指定了未经核验的构建特性时返回 `UnknownCapability`。支持范围限于下列组合。

| 能力 | 范围及证据 |
| --- | --- |
| SOCKS5、路由、TCP | 已用本机 SOCKS5 上游验证无认证及密码认证、精确域名、域名后缀、规则优先级、直连和拒绝。行为测试仅限 TCP。 |
| HTTP/HTTPS、VLESS、VMess、Trojan、Shadowsocks | 实验性。混合配置通过内核配置检查。VLESS 支持无加密及可选 TCP + TLS Vision，VMess 要求 alterId 为 0，Trojan 要求 TLS。Shadowsocks 限无插件的 AES-128/256-GCM 和 chacha20-ietf-poly1305。 |
| WebSocket、gRPC | 实验性。限 VLESS、VMess 或 Trojan。支持简单路径及 Host，或单一 gRPC 服务名。Xray 两个基线均[标记为废弃](https://github.com/XTLS/Xray-core/blob/676eaf66f8f05d4d558ee7a74b4736623d3feeb9/infra/conf/transport_internet.go)，生成时返回告警。 |
| TLS、Reality | 实验性。支持 SNI、有限的 ALPN 和客户端指纹。Reality 限 VLESS TCP，`spiderX` 仅限 Xray。生成器拒绝关闭证书校验、证书固定、ECH 及不支持的指纹。 |
| Hysteria2、TUIC v5、AnyTLS | 实验性，限 sing-box 和 mihomo。支持 Hysteria2 密码和可选 salamander 混淆、TUIC v5 用户认证及 AnyTLS 密码。仅验证了配置加载。 |
| 链式代理 | 通过 [sing-box detour](https://sing-box.sagernet.org/configuration/shared/dial/)、[mihomo dialer-proxy](https://wiki.metacubex.one/en/config/proxies/dialer-proxy/) 和 [Xray sockopt.dialerProxy](https://xtls.github.io/en/config/transport.html) 映射。两跳 SOCKS5 已做 TCP 回环测试。 |
| 代理组 | [sing-box selector](https://sing-box.sagernet.org/configuration/outbound/selector/) 和 [mihomo select](https://wiki.metacubex.one/en/config/proxy-groups/select/) 可互转，保留成员顺序。只支持首成员默认选中。sing-box 不接受组内拒绝动作，Xray 不生成代理组。 |
| 导入的 DNS 策略 | `PolicyIr.dns` 仅同内核往返。sing-box 支持单个 [UDP 服务器](https://sing-box.sagernet.org/configuration/dns/server/udp/)，端口 53。Xray 和 mihomo 支持 IP 服务器列表。App 自定义解析器使用 `runtime.dns`。 |
| 外部引用 | 仅同内核生成 HTTPS 引用。支持 sing-box 的 source / binary 规则集、mihomo 的 [domain YAML 规则集](https://wiki.metacubex.one/en/config/rule-providers/) 和代理组通过 `use` 引用的 [HTTP 订阅源](https://wiki.metacubex.one/en/config/proxy-providers/)。不继承本地缓存路径。库不下载资源，运行生成的配置前请审核地址。 |
| 节点 UDP 选项 | `NodeIr.udp` 参与指纹计算。SOCKS5、VLESS、VMess、Trojan、Shadowsocks 在 mihomo 使用 [udp](https://wiki.metacubex.one/en/config/proxies/)，在 sing-box 使用 network。Xray 仅接受 VLESS 显式开启并报告 `NativeUdp`，沿用[原生 Flow 行为](https://xtls.github.io/en/config/outbounds/vless.html)，Vision 可能拦截 UDP 443。显式关闭时拒绝无法保留该限制的目标组合。 |
| 入站 | `socks_port`、`http_port` 均可选，只允许回环地址，端口不能为零或重复。HTTP 入站仅做配置检查。 |

生成器为节点分配 `proxy-1` 等标签，避免重复显示名或规则分隔符造成歧义。`Built.outbound_tags` 提供节点 ID 与实际标签的映射。标签可能随节点顺序改变。多节点可用 `opts.default_node` 指定出口，或使用 `PolicyIr::global(id)` 和 `PolicyIr::split(rules, final_action)`。已有最终动作时禁止再设置默认节点。

规则按输入顺序匹配。精确域名与后缀仅接受 ASCII 域名，后缀含域名本身和子域名。sing-box 使用 [route 或 reject 动作](https://sing-box.sagernet.org/configuration/route/rule_action/)，最终阻断使用覆盖 TCP 和 UDP 的拒绝规则。Xray 按[路由约定](https://xtls.github.io/en/config/routing.html)把默认出口排在首位。mihomo 输出 YAML 可读的 JSON 流式语法，并在[规则](https://wiki.metacubex.one/en/config/rules/)末尾显式添加 MATCH。

`Match::DomainKeyword` 接受 ASCII 字母、数字、点、连字符和下划线。`Match::IpCidr` 要求网络地址和前缀长度，例如 `10.0.0.0/8` 或 `fd00::/8`。网段规则仅匹配可用的目标 IP，不要求为匹配规则额外解析域名。mihomo 输出 `no-resolve`，Xray 使用 `AsIs`。完整导入时，不带 `no-resolve` 的 mihomo 网段规则不在支持范围内。

默认 `Strict`，目前 `Compatible` 与其采用相同限制。`BestEffort` 可跳过未被使用的不兼容节点，保留原因及 `SkippedNode` 告警。不会跳过错误规则、被引用的节点或无法识别的输入行。

## 校验示例

以下示例参与 `cargo test`。调用方选择内核，`BuildOptions::new` 使用该内核的固定稳定版和 `Strict`。如需测试版，设置 `opts.target = Target::preview(Kernel::SingBox)`。

```rust
use xform_rust_core::*;

let input = r#"{
    "ir_version": 1,
    "nodes": [{
        "id": "a", "name": "Demo", "server": "example.org", "port": 1080,
        "protocol": {"Socks5": null}
    }],
    "policy": {"final_action": {"Proxy": {"Node": "a"}}}
}"#;
let opts = BuildOptions::new(Kernel::SingBox);
let parsed = parse(input, None)?;
let report = validate(&parsed.profile, &opts)?;
assert!(report.is_structurally_valid());
assert!(report.can_build());
assert_eq!(report.compatibility, SupportStatus::Supported);
assert!(capabilities(&opts.target)?.is_baseline);
assert_eq!(convert(input, &opts)?, build(&parsed.profile, &opts)?);
# Ok::<(), xform_rust_core::Error>(())
```

## 接口边界

| API | 当前行为 |
| --- | --- |
| `extract_nodes(input, &ImportOptions)` | 只提取节点，支持格式提示和资源上限，不解析源策略的语义。 |
| `imported.build(policy, &opts)` | 消费本次导入的节点，按应用策略生成配置，成功和失败都保留导入诊断。 |
| `parse(input, hint)` | 自动识别 URI 列表、Base64 订阅、IR JSON、sing-box、Xray 和 mihomo 配置。可传入对应的 `Format` 提示。直接输入 IR 时引用检查交给 `validate`。 |
| `parse_with_limits(input, hint, limits)` | 同一解析入口，允许指定资源上限。 |
| `validate(profile, opts)` | 检查结构、引用及目标组合。`is_structurally_valid()` 只检查 IR，`can_build()` 还检查能否生成，`compatibility` 标明验证程度。 |
| `capabilities(target)` | 按内核、标签、渠道和 SHA 匹配基线。滚动版与 nightly 必须提供 40 位十六进制 SHA。未核验功能返回 `Unknown`。 |
| `build(profile, opts)` | 与 `validate` 共享校验及语义转换流程，按目标序列化为脱敏包装的配置字符串。 |
| `convert(input, opts)` | 使用相同解析入口及 `build`，应用 `input_hint` 和 `limits`，按阶段保留诊断。 |

IR 还可表达链式拨号、组、按序规则、AND/OR/NOT、规则集引用、DNS 服务器及最终动作。未指定的安全选项使用 `None`，显式关闭证书验证使用 `Some(false)`。只接受 IR v1，其他版本返回 `UnsupportedIrVersion`，升级时需显式迁移。旧版 IR JSON 可继续读取。构造 Rust 结构体时请补充 `NodeIr.source_id`，并使用 `..Default::default()` 补齐 `TlsOptions` 和 `Limits` 的新增字段。未知 IR JSON 字段会被拒绝，原始扩展请放入 `NodeIr.extras`。

新增 `NodeIr.udp`、`PolicyIr.providers`、`Group.providers`、`DnsPolicy.source`、`RuleSet.format` 和 `Limits.max_yaml_depth`。旧 JSON 缺省这些字段仍可读，Rust 结构体字面量需要补齐字段。生成 DNS 和规则集时需明确来源或格式。匹配 `OutboundRef` 时还需考虑组内的 `Direct` 和 `Block`。

新增的 `Group.strategy` 和 `BuildOptions.runtime` 在 Rust 字面量中需要补齐，前者在旧 IR JSON 中默认为手选。暂不支持 Hysteria v1 内核配置生成、复合条件生成、任意内核 DNS 策略互转及版本范围推断。App 运行参数不属于可往返的 IR，更新订阅请使用 `extract_nodes` 或 `import_batch`。部分 JSON 特征冲突返回 `AmbiguousFormat`，可判定的提示冲突返回 `FormatMismatch`。无法判断时返回 `UnknownFormat`。

## 安全与限制

- 默认最多 1 MiB 输入、每次 Base64 解码最多 1 MiB、48 层 JSON 或 YAML 容器（硬上限 64）、4096 个节点、8192 条展开后的规则、16 层条件、32 条连续出站引用边。引用图通过迭代拓扑遍历检查。直接传入 `Profile` 时仍检查节点数、规则数和条件深度。
- YAML 通过 [saphyr-parser 0.4.1](https://docs.rs/saphyr-parser/0.4.1/saphyr_parser/enum.Event.html) 逐事件读取。内核配置拒绝 JSON 和 YAML 的重复键。
- 对外部文本使用 `parse` 或 `parse_with_limits`。直接调用 Serde 反序列化会绕过库的限制和错误脱敏。诊断使用固定消息和结构路径，程序可按 `DiagnosticCode` 处理，序列化代码为 snake_case。
- `Secret` 的 Debug 和 Display 脱敏。**Serde 序列化和 `Secret::expose()` 输出明文**。不要记录真实配置。敏感信息应放在认证、服务器引用或原始扩展的 Secret 字段中，不要写入名称和 ID。调用方负责存储安全。
- 使用 Rust 2024。依赖 [serde](https://crates.io/crates/serde/1.0.230)、[serde_json](https://crates.io/crates/serde_json/1.0.157)、[base64](https://crates.io/crates/base64/0.23.1)（关闭默认 SIMD）、[percent-encoding](https://crates.io/crates/percent-encoding/2.3.2)、[blake3](https://crates.io/crates/blake3/1.8.9)（pure）。serde_json 最低版本覆盖 [RUSTSEC-2026-0649](https://rustsec.org/advisories/RUSTSEC-2026-0649.html)、[0650](https://rustsec.org/advisories/RUSTSEC-2026-0650.html) 和 [0659](https://rustsec.org/advisories/RUSTSEC-2026-0659.html) 的修复。

## 上游版本基线

2026-12-21 核对了 GitHub 官方 Releases、发布说明、标签指向和下表各提交的配置源码。稳定版以 `releases/latest` 为准，测试版按官方 `prerelease` 标记选择。通过 `git ls-remote --tags` 复核 SHA。表中时间为 UTC。内核实测范围见下方验收说明。

| 内核 | 渠道及发布页 | 发布时间或滚动更新时间 | 固定提交及配置源码 |
| --- | --- | --- | --- |
| sing-box | 稳定 [v1.14.10](https://github.com/SagerNet/sing-box/releases/tag/v1.14.10) | 2026-12-18 08:28:58 | [`b6687472371b340a3eb800beeba34d899c5df659`](https://github.com/SagerNet/sing-box/blob/b6687472371b340a3eb800beeba34d899c5df659/option/options.go) |
| sing-box | Beta [v1.15.0-beta.4](https://github.com/SagerNet/sing-box/releases/tag/v1.15.0-beta.4) | 2026-12-19 15:55:27 | [`cabe4b2386ce26fac20e9309bc1e59d45e84170d`](https://github.com/SagerNet/sing-box/blob/cabe4b2386ce26fac20e9309bc1e59d45e84170d/option/options.go) |
| Xray-core | 稳定 [v26.11.9](https://github.com/XTLS/Xray-core/releases/tag/v26.11.9) | 2026-11-09 05:31:16 | [`676eaf66f8f05d4d558ee7a74b4736623d3feeb9`](https://github.com/XTLS/Xray-core/blob/676eaf66f8f05d4d558ee7a74b4736623d3feeb9/infra/conf/xray.go) |
| Xray-core | 预发布 [v26.9.30](https://github.com/XTLS/Xray-core/releases/tag/v26.9.30) | 2026-09-30 07:41:08 | [`b26a91de4f3294e26a0ad0a970b81a386a41f789`](https://github.com/XTLS/Xray-core/blob/b26a91de4f3294e26a0ad0a970b81a386a41f789/infra/conf/xray.go) |
| mihomo | 稳定 [v1.19.35](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35) | 2026-12-12 09:47:27 | [`af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0`](https://github.com/MetaCubeX/mihomo/blob/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0/config/config.go) |
| mihomo | 滚动 [Prerelease-Alpha](https://github.com/MetaCubeX/mihomo/releases/tag/Prerelease-Alpha) | 2026-12-21 02:56:06 | [`9417623fbb0dde508c0edaacc2a982a6adde8ea0`](https://github.com/MetaCubeX/mihomo/blob/9417623fbb0dde508c0edaacc2a982a6adde8ea0/config/config.go) |

Xray 的日期式标签无法推断渠道，核验时最新预发布早于最新稳定版。mihomo 的滚动发布页沿用 2024 年的创建时间，表中采用发布说明里的本次构建时间，制品标识为 `alpha-9417623`。复现时请使用固定提交。

## 工程目录

```text
.
├── Cargo.toml、Cargo.lock、README.md
├── .github/workflows/   ci.yml、upstream.yml
├── examples/app-policy.json
├── src/
│   ├── lib.rs、api.rs、caps.rs、diagnostic.rs、runtime.rs
│   ├── ir.rs、validate.rs、pipeline.rs
│   ├── parse.rs、yaml.rs
│   ├── uri/        mod.rs、options.rs、vmess.rs
│   ├── import/     mod.rs、nodes.rs、policy.rs
│   ├── lowering.rs
│   └── generate/   mod.rs、singbox.rs、xray.rs、mihomo.rs
└── tests/
    ├── core.rs、capabilities.rs、pipeline.rs、subscriptions.rs
    ├── extract.rs、import.rs、generation.rs、runtime.rs、benchmark.rs
    └── kernels/    fetch.py、check.py、upstream.py
```

从 `parse.rs` 进入对应格式的解析器，得到 `Profile`。`pipeline.rs` 提供可选节点处理。`validate.rs` 检查结构和引用，`lowering.rs` 根据目标能力生成执行计划，`generate/` 负责输出各内核的字段。文件、进程和网络操作只存在于测试侧。

## 本地验收

先安装 `wasm32-unknown-unknown` 标准库。CI 在 Windows、Linux 和 macOS 使用锁文件执行检查。

```sh
cargo build --locked
cargo fmt --all -- --check
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo test --locked --all-features
cargo check --locked --target wasm32-unknown-unknown
```

### 真实内核测试

Windows x64 环境下运行 `python -B tests/kernels/check.py`，或手动触发 GitHub Actions 中的 Rust 工作流。测试脚本使用 curl 下载六个固定制品，按 GitHub Releases 提供的 SHA-256 校验后解压至 `target/kernels`。滚动 Alpha 的历史文件可能被上游移除，脚本只接受同一校验和的本地存档或官方文件。

普通 `cargo test` 执行 36 种源与目标组合的往返测试，核对混合配置中九个节点的连接指纹、规则顺序和默认出口。专用用例导出入口由上述脚本单独执行。脚本调用 sing-box check、Xray run -test、mihomo -t。每版检查 13 份配置，涵盖基础路由、Reality、原生策略、跨内核转换、应用策略、DNS、混合端口、TUN 和回环场景。sing-box 和 mihomo 各版另验扩展协议、UDP 选项、规则集及代理组，mihomo 各版还验订阅源引用。

2026-12-21 本地通过 96 次配置校验和 30 组回环测试。每版验证无认证、密码认证、两跳 SOCKS5、应用策略和运行参数。应用策略用例从默认拒绝的订阅提取节点，验证域名关键词拒绝、后缀代理和 IPv4 网段直连。运行参数用例在同一端口验证 SOCKS5 与 HTTP CONNECT 双向数据，并用本地 UDP DNS 服务器验证直连域名查询。两版 mihomo 将 `localhost` 按[内置静态映射](https://github.com/MetaCubeX/mihomo/blob/af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0/config/config.go)传成 127.0.0.1，其他内核保留域名。六个版本均原样传递 `via.localhost`。未创建 TUN 设备，未验证远端协议握手、DoH 证书、外部订阅下载、动态组实际切换及 UDP 代理转发。

### 性能和上游检查

运行 `cargo test --locked --release --test benchmark -- --ignored --nocapture`。测试预热一次再采样 21 次。本机 Windows x64 在 1,000 个节点和 5,000 条外部规则的 YAML 上，提取节点中位耗时约 8.4 ms。为 1,000 个节点和 1,000 条应用规则生成配置，sing-box、Xray 和 mihomo 中位耗时分别约 4.4、4.9 和 2.6 ms。数字仅用于同机回归对照。

运行 `python -B tests/kernels/upstream.py` 核对官方稳定版和预发布标签及提交。可手动运行 `.github/workflows/upstream.yml`，或设置仓库变量 `XFORM_TRACK_UPSTREAM=true` 开启每日检查。工作流报告版本、发布说明和配置源码差异，执行固定版本回归及 `cargo audit`。若上游发生变化，任务报告待审核状态。新版本需重新验证，不会自动修改默认目标、发布 crate 或运行未经固定的新制品。
