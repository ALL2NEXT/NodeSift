# Tauri IPC 契约

TypeScript 命令与参数由 [native-contracts.ts](../src/shared/model/native-contracts.ts) 声明。[transport.ts](../src/core/ipc/transport.ts) 将命令名、参数和成功结果关联起来。各模块在自己的组装入口或适配器接入传输，Rust 在 [app/mod.rs](../src-tauri/src/app/mod.rs) 注册命令。Tauri 命令的命名采用 snake_case，前端参数和 Serde 载荷采用 camelCase。下表列出 12 个应用命令，不包括剪贴板和文件对话框等插件调用。

| 命令 | 原生归属和前端调用 | 参数 | 成功结果 |
| --- | --- | --- | --- |
| `fetch_subscription` | subscription，`subscription/composition.ts` | `url`，可选 `userAgent`、`requestId`、`skipCertificateVerification`、`maxRedirects`、`timeoutSeconds`、`maxBytes` | `FetchedSubscription`，含 `content`、`finalUrl`、`bytes`、`usedUserAgent`、可空的 `contentType` 和 `subscriptionUserInfo` |
| `cancel_subscription` | subscription，`subscription/composition.ts` | `requestId` | `boolean` |
| `run_node_test` | testing，保留的单探针入口 | `request: NodeTestRequest`，包含 `server`、`port`、`kind` 和可选的单一 `proxy` Mihomo 配置 | `NodeTestResponse`，`success` 及适用的采样、结果和错误明细 |
| `run_node_test_group` | testing，`testing/composition.ts` | `request: NodeTestGroupRequest`，包含可选 `requestId` 和同一节点的 `probes: NodeTestRequest[]` | `NodeTestGroupResponse`，按原顺序返回各探针的 `kind` 和 `response` |
| `cancel_node_tests` | testing，`testing/composition.ts` | `requestId` | `boolean`，并终止匹配节点组及其 Mihomo 进程 |
| `lookup_node_regions` | location，`location/composition.ts` | `nodes: {id, server}[]`、`lookupMethod`、可空的 `geoIpDatabasePath`、`concurrency` | `{id, countryCode}[]`，`countryCode` 可为 `null` |
| `read_text_file` | file，`import/composition.ts` | `path` | UTF-8 字符串，移除起始 BOM |
| `capture_full_screens` | capture，`import/composition.ts` | 空 | 每个屏幕的一条 Base64 PNG |
| `save_text_file` | file，`export/application/actions.ts` | `path`、`content` | 保存后的 `.txt` 路径 |
| `save_xlsx_file` | file，`export/application/actions.ts` | `path`、`contentBase64` | 保存后的 `.xlsx` 路径 |
| `save_png_file` | file，`export/application/actions.ts` | `path`、`contentBase64` | 保存后的 `.png` 路径 |
| `save_diagnostics_file` | file，`export/application/actions.ts` | `path`、`content` | 保存后的 `.json` 路径 |

## 节点测试

[桌面端入口](../src/modules/testing/composition.ts) 统一调用 `run_node_test_group`，即使工具栏只启动一个探针。每个请求只包含一个节点，`requestId` 由批次和行标识组成。批次并发由 [TypeScript 调度器](../src/modules/testing/application/scheduler.ts) 控制，行 ID 留在前端，不随探针发送；清空测试结果时会通过 `cancel_node_tests` 主动终止在途请求。

下面的示例展示一次分组调用的参数和可能的返回值。数字仅用于说明字段含义。

```json
{
  "request": {
    "requestId": "test-1:row-id",
    "probes": [
      { "server": "node.example.test", "port": 443, "kind": "tcping", "timeoutMs": 2000 },
      { "server": "node.example.test", "port": 443, "kind": "loss", "lossAttempts": 10 }
    ]
  }
}
```

```json
{
  "results": [
    { "kind": "tcping", "response": { "success": true, "latencyMs": 18 } },
    { "kind": "loss", "response": { "success": true, "lossRate": 10, "lossAttempts": 10, "lossSuccesses": 9 } }
  ]
}
```

### 调度和错误

- 发送前检查可用性。缺少必要地址、端口或兼容代理配置时，前端记为 `unavailable`。只有可执行的探针才进入请求，无可执行探针时跳过 IPC。
- [Rust 协调器](../src-tauri/src/modules/testing/coordinator.rs) 要求组内的 `server`、`port` 一致，否则拒绝整个调用。直连探针可并行执行。代理探针各自携带同一份 Mihomo `proxy` 映射，共享一次 `CoreProcess` 生命周期并按顺序执行。不同节点组各自管理进程。
- 组内代理配置缺失、互不一致或进程启动失败时，相应代理探针返回 `success: false`，已提交的直连探针仍返回结果。原生层按请求顺序输出，前端按 `kind` 匹配。缺失对应结果时该项记为错误。
- `server`、`port`、`kind` 必填，Rust 的 `port` 类型是 `u16`。其他请求字段允许省略或传 `null`。响应会省略空的可选字段和空数组。前端只发送非空探针组，Rust 序列化空组时会省略 `results`。

### 探针字段

所有计时字段均为毫秒。下表列出 [桌面测试计划](../src/modules/testing/domain/plans.ts) 使用的参数。三项代理测试还需要 `proxy`。

| `kind` | 请求参数与执行方式 | 响应明细 |
| --- | --- | --- |
| `tcping` | `timeoutMs` 为 500–120,000，直接连接端口 | `latencyMs` |
| `loss` | `lossAttempts` 为 1–50，默认 10。相邻尝试间隔 100，桌面端使用原生默认单次超时 1,500 | `lossRate` 为百分比，另有 `lossAttempts`、`lossSuccesses`。统计成功时丢包率可为 100% |
| `url204` | `url`、`timeoutMs`（1,000–30,000）。调用 Mihomo 本地 Clash API 执行一次 URLTest | `latencyMs` |
| `bandwidth` | `url`、`durationMs`（1,000–60,000）、`bandwidthStreams`（1–8）。前端设置 `timeoutMs = durationMs + 6000`，预热 1,000 后开始计量 | `downloadMbps`、`downloadMaxMbps`、可选 `downloadJitterMbps` 和 `downloadSamples`，采样项为 `{durationMs, mbps}` |
| `entry` | `entryDnsUrl` 为空时用系统 DNS。字面量 IP 直接识别。另有 `entryDnsRetries`、`timeoutMs`、`detectCdnType` | IP 检测结果 |
| `exit` | `exitIpRetries`、`timeoutMs`、`detectCdnType`。按 IPv4、IPv6 顺序独立查询，再用双栈源补充 | IP 检测结果 |

### IP 检测结果

入口和出口的查询超时范围为 1,000–30,000，重试次数为 0–5。出口每个地址族的每轮查询共享一个超时窗口，切换备用源不会重置该窗口。一次完整探测可能跨越多个窗口。

- `ipv4` 和 `ipv6` 保存地址列表。`ipv4Status` 和 `ipv6Status` 可为 `detected`、`empty`、`timeout`、`failed`、`not-tested`。错误分别在 `ipv4Error` 和 `ipv6Error` 中。
- [结果模型](../src-tauri/src/modules/testing/model.rs) 将任一侧的 `detected` 或 `empty` 视为得到了查询结果。因此 `success: true` 也可能没有地址。展示时还需查看 `ipStack`（`dual`、`ipv4`、`ipv6`、`unknown`）、`ipCount` 和 `detectionTimeMs`。
- 仅当 `cdnTypeDetected === true` 时解读 `cdnProvider`。表格对 Cloudflare 显示 CF，其他已检测结果显示非 CF。旧响应缺少检测标志时不能推断为非 CF。

## 订阅、地区与文件

订阅拉取每次接收一个 URL，`requestId` 用于匹配取消请求。`timeoutSeconds` 的单位是秒，`maxBytes` 限制单次响应正文且不得超过 64 MiB。Rust 在读取 `Content-Length` 和每个响应块时检查上限，全部在途订阅共享 64 MiB 缓冲预算。订阅并发由前端控制，`cancel_subscription` 只针对订阅请求。桌面端按偏好显式发送 `skipCertificateVerification`，首次使用默认值为 `true`。直接调用命令且省略该字段时，[Rust 默认值](../src-tauri/src/modules/subscription/model.rs) 为 `false`。

显示地址只保留协议、主机以及路径/查询参数是否存在，不写入用户名、路径令牌或查询值。地区的本地 GeoIP 数据库按文件路径、大小和修改时间缓存在应用状态中，首次解析在阻塞线程池执行，后续分批查询复用同一份内存索引。

地区的 `NODE_NAME` 方式在前端完成。原生查询接受 `LOCAL_GEOIP` 或 `REMOTE_API`，并发由 `concurrency` 指定。桌面端传 `geoIpDatabasePath: null`，本地方式读取随包数据库。节点地区识别用行 ID，检测到的 IP 地区查询以地址作 ID，每批最多取 128 项，分方向调用。调用方按 ID 关联返回值，未识别时 `countryCode` 可为 `null`。

保存命令校验绝对路径、目标扩展名和 64 MiB 上限。TXT 和 JSON 接收 UTF-8 文本，XLSX 和 PNG 使用 Base64 传输并校验解码后的大小。运行日志复用 `save_text_file`，有损转换日志使用 `save_diagnostics_file`。

订阅、文件和截图命令的拒绝值使用 `CommandError`，含 `code`、`message`、可空的 `status`。节点测试命令也可能以字符串拒绝。传输层统一转换为 `NativeCommandError`。探针响应中的 `success: false` 属于已返回的业务结果。

## 契约验证

[契约测试](../tests/ipc-contract.test.mjs) 对照 Rust 注册表和 TypeScript 命令映射，并验证请求响应和错误转换。[共享样例](../tests/fixtures/native-contract.json) 同时用于 Rust Serde 测试。变更命令时同步更新两端模型、调用方、注册、样例、测试及本页。
