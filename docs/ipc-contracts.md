# Tauri IPC 契约

TypeScript 命令与参数由 `src/shared/model/native-contracts.ts` 声明。`core/ipc/transport.ts` 将命令名、参数和成功结果关联起来。各模块在自己的组装入口或适配器接入传输，Rust 在 `src-tauri/src/app/mod.rs` 注册命令。Tauri 命令的命名采用 snake_case，前端参数和 Serde 载荷采用 camelCase。

| 命令 | 原生归属和前端调用 | 参数 | 成功结果 |
| --- | --- | --- | --- |
| `fetch_subscription` | subscription，`subscription/composition.ts` | `url`，可选 `userAgent`、`requestId`、`skipCertificateVerification`、`maxRedirects`、`timeoutSeconds` | `FetchedSubscription`，含 `content`、`finalUrl`、`bytes`、`usedUserAgent`、可空的 `contentType` 和 `subscriptionUserInfo` |
| `cancel_subscription` | subscription，`subscription/composition.ts` | `requestId` | `boolean` |
| `run_node_test` | testing，`testing/composition.ts` | `request: NodeTestRequest`，包含 `server`、`port`、`kind` 和可选的单一 `proxy` Mihomo 配置 | `NodeTestResponse`，`success` 及适用的采样、结果和错误明细 |
| `run_node_test_group` | testing，`testing/composition.ts` | `request: NodeTestGroupRequest`，包含同一节点的 `probes: NodeTestRequest[]` | `NodeTestGroupResponse`，按原顺序返回各探针的 `kind` 和 `response` |
| `lookup_node_regions` | location，`location/composition.ts` | `nodes: {id, server}[]`、`lookupMethod`、可空的 `geoIpDatabasePath`、`concurrency` | `{id, countryCode}[]`，`countryCode` 可为 `null` |
| `read_text_file` | file，`import/composition.ts` | `path` | UTF-8 字符串，移除起始 BOM |
| `capture_full_screens` | capture，`import/composition.ts` | 空 | 每个屏幕的一条 Base64 PNG |
| `save_text_file` | file，`export/application/actions.ts` | `path`、`content` | 保存后的 `.txt` 路径 |
| `save_xlsx_file` | file，`export/application/actions.ts` | `path`、`contentBase64` | 保存后的 `.xlsx` 路径 |
| `save_png_file` | file，`export/application/actions.ts` | `path`、`contentBase64` | 保存后的 `.png` 路径 |
| `save_diagnostics_file` | file，`export/application/actions.ts` | `path`、`content` | 保存后的 `.json` 路径 |

`run_node_test` 继续接受单个探针，`run_node_test_group` 接受同一节点的探针列表；`tcping`、`loss` 和 `entry` 直连执行，其余代理探针在同一个 `CoreProcess` 生命周期内顺序执行。请求只包含一个 `proxy` 对象，不再携带核心类型、出站或端点。丢包探针默认连续尝试 10 次，间隔 100 毫秒，单次超时 1500 毫秒；可通过 `lossAttempts` 配置次数。结果在 `lossRate` 中返回百分比，并附带 `lossAttempts` 和 `lossSuccesses` 样本计数。Mihomo 配置不可用或启动失败时，代理探针各自返回失败响应，直连探针结果仍会返回。可选字段仍可省略或传 `null`。成功响应仍省略为 `None` 的检查明细和空采样数组。不可用探针由前端记录为 `unavailable`。原生返回的 `success: false` 仍表示相应执行结果。

TCPing 的 `timeoutMs` 取值范围为 500 至 120000 毫秒。入口与出口 IP 地址检测共用一套结果模型：`ipv4`、`ipv6` 地址列表，`ipv4Status`、`ipv6Status`（`detected`、`empty`、`timeout`、`failed`、`not-tested`），`ipStack`（`dual`、`ipv4`、`ipv6`、`unknown`），`ipCount`、`detectionTimeMs`、`ipv4Error`、`ipv6Error`。入口检测解析域名的 A/AAAA 记录或直接识别字面量 IP，保留全部有效地址并分别报告两个地址族状态；入口结果只表示解析观测，不代表节点可连接。出口检测独立探测 IPv4 与 IPv6（不根据入口地址族推断），IPv4/IPv6 各自使用专用查询源并在失败时切换到支持对应地址族的备用源；双栈查询源仅作为补充，不能替代两个独立地址族探测。出口超时和重试按地址族分别计算，每轮查询在单个超时窗口内切换查询源。`entryDnsRetries` 与 `exitIpRetries` 为失败重试次数，`timeoutMs` 为对应查询超时。

远程订阅拉取和各节点测试的批次并发由 TypeScript 调度。`fetch_subscription` 和旧版 `run_node_test` 每次接收一项任务；`run_node_test_group` 每次接收一个节点的一组探针。`lookup_node_regions` 的 `concurrency` 继续控制地区查询并发。

`entry` 和 `exit` 响应包含 `cdnTypeDetected`，明确表示该次结果是否运行了 CDN 类型检测；若一个地址族失败而另一个地址族成功，响应仍为部分成功并保留双方状态与错误信息，只有两个地址族都失败或超时时 `success` 才为 `false`。类型标签仅在值为 `true` 时生成；旧响应或未执行检测的响应不得从空 `cdnProvider` 推断为非 CF。

Rust 订阅、文件和截图命令复用 `CommandError`，包含 `code`、`message`、可空的 `status`。旧版节点测试拒绝仍可为字符串。TypeScript 将两种拒绝转换为 `NativeCommandError` 后交给调用模块。地区查询失败或找不到地区时保留该命令原有的结果形态。

文件、地区、订阅和节点测试命令维持各自的参数和返回形态；新增的分组测试命令与旧单探针命令并存。文本、工作簿、图片和日志保存均校验绝对路径、扩展名和大小。

`tests/ipc-contract.test.mjs` 对照 TypeScript 命令映射与 Rust 注册，并检查单探针和探针组请求响应字段及错误转换。`tests/fixtures/native-contract.json` 同时被 Rust Serde 测试读取，以核对 JSON 字段、空值和可选字段。文件、GeoIP 和测试内核还由各自的原生测试覆盖。
