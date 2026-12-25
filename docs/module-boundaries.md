# 模块边界

## 公共入口

| 模块 | 业务 API | 应用组装方式 |
| --- | --- | --- |
| conversion | `convertText`、`convertSources`、`convertSourcesAsync`、`encodeProxyNode`、`detectSubscriptionInput`及相应模型 | `createConversionRunner`、`mountConversion` |
| subscription | 并发计算、地址显示及订阅获取端口类型 | `mountSubscription` 接收应用注入的内容探测 |
| node | `createNodeCollection`、行模型、语义去重、清洗和通用名称更新 | `prepareNodeMaintenance` 在测试设置迁移前读取旧值 |
| rename | 三段线路名称生成、`RenameSettings`、批量 `renameNodes` | `prepareRename` 注入 node、testing、location 公开 API 与 URI 编码器 |
| testing | `assessNodeTestReadiness`、链路/IP 质量分组、测试类型及结果读接口 | `mountTesting` 注入原生分组执行器 |
| location | 名称识别、地区码和查询视图 | `mountLocation` 注入查询及文件选择 |
| import / export | 由应用接入各自的 `composition.ts` | `mountImport`、`mountExport` |
| output | 由应用接入 `composition.ts` | `mountOutput` 接收节点、地区及测试结果读方法 |
| settings | 由应用接入 `composition.ts` | `mountSettings` 连接应显示的设置面板 |

模块引用关系以 `api.ts` 为边界。应用入口通过各模块 `composition.ts` 注入具体存储、IPC、对话框及跨模块操作。Worker 入口由 `src/app/main.ts` 的静态 URL 注册到 `src/workers/conversion.worker.ts`，Worker 自身只通过 conversion API 解析和编码。

转换模块的 `domain/submorph.ts` 通过 `#submorph` 调用本地 WASM。Rust 适配器位于 `submorph/src/lib.rs`，只接受内存数据。桌面端仅在 Worker 实例化 WASM。主窗口使用随节点返回的 URI 进行重命名。Node 测试直接加载同一个 WASM 文件。应用保留来源、字段兼容性和去重逻辑，扩展格式通过解析器注册表的兼容路径处理。Worker 内的 Rust 适配器在完整 `Proxy` 存活时分别生成分享链接与测试出站。上游 `Proxy` 未实现 Serde，跨线程传递的是节点投影、各目标结果和不含原文的诊断，禁止把整个对象写入原生 IPC 或日志。测试只传送筛选后的单个出站或端点。

### 转换诊断与测试出站

- `shared/model/target-semantics.ts` 按协议、目标、传输方式和选项值判断。URI 导出还检查编码器实际读取的字段。日志中的 `origin` 区分 submorph 与 NodeSift，`target` 区分 URI、Xray、sing-box。元数据、等价默认值和显式禁用的子参数保留分类，不计入有损字段。日志不写入认证冲突原值。
- `core/engine/profile.ts` 优先使用 Rust 在无策略配置中生成的出站。特殊扩展与未能直接渲染的节点走受限适配器。所有非 VLESS 协议使用 sing-box；VLESS 优先使用 sing-box，只有传输层、安全层或扩展参数无法被内置 sing-box v1.15.0-beta.4 无损支持时才回退 Xray-core，回退后仍无法无损支持的参数报错而不是静默丢弃（能力判定见 `shared/model/target-semantics.ts` 与 `tests/target-semantics.test.mjs`）。无法保持转发约束时阻止代理测试，直连探测仍独立可用。
- 默认值核对位置见 `third_party/submorph/src/input/clash.rs`（Hysteria2 隐式 TLS）、`output/links.rs`（HTTP 伪装）、`third_party/xray-core/transport/internet/headers/http/config.go`（GET）、`transport/internet/grpc/dial.go`（单流）及 `third_party/sing-box/transport/v2rayhttp/client.go`（PUT）。Xray 的 XUDP 管理与 TCP 复用分别由 `app/proxyman/outbound/handler.go` 控制。
- `tests/target-semantics.test.mjs` 使用 18 个字段、16 组脱敏样例。原始日志已隐藏认证值，等值与冲突场景分别验证。样例为行为对照，不能替代真实节点连通性验证。

## 存储和写入

| 数据所有者 | 键或数据源 |
| --- | --- |
| node | `nodesift.cleaning-settings`。兼容 `nodesift.node-test-settings` 中历史带宽清洗阈值，并将历史协议/地区名单设置迁移为清洗规则 |
| rename | `nodesift.batch-rename-settings`，schema 3。迁移 schema 2 与旧平铺字段，保留可选标签设置并移除地区开关 |
| testing | `nodesift.node-test-settings`，当前 schema 14。保存拓扑测试子项选择、丢包探测次数以及精简后的入口/出口 IP 地址检测参数（入口 DNS 方式、并发、超时、失败重试；出口并发、超时、失败重试）；超时保存为毫秒，并发保存为固定数量。迁移时优先恢复已保存的固定数量并忽略已废弃的地址族、出口查询源选择与排序字段 |
| location | `nodesift.entry-region-method`、`nodesift.exit-region-method`、`nodesift.entry-region-concurrency`、`nodesift.exit-region-concurrency`。历史键为有序列表 `nodesift.entry-region-methods`、`nodesift.exit-region-methods`（迁移时取原首选方式），以及 `nodesift.region-lookup-methods`、`nodesift.region-lookup-concurrency`、`nodesift.geoip-database-path` 及 `nodesift.detected-ip-region-methods`、`nodesift.detected-ip-region-concurrency`、`nodesift.detected-ip-geoip-database-path`；自定义 GeoIP 数据库路径键 `nodesift.entry-geoip-database-path`、`nodesift.exit-geoip-database-path` 已停用 |
| output | `nodesift.output-table-column-widths.v2`、`nodesift.output-table-column-visibility.v1` |
| subscription | `nodesift.subscription-settings`。远程请求并发保存为固定数量。TypeScript 和 Rust 在构建时使用同一份 `shared/model/subscription-user-agents.json` |
| settings | `nodesift.settings-category`，记忆最近打开的一级分类 |

节点集合提供只读快照及显式的替换、删除、通用名称更新。批量命名由 rename 模块读取 node、testing 和 location 的公开 API，按入口、出口、整条线路分段生成名称。启用直连简化后，只对入口与出口分析均成功且出口 IP 匹配任一入口 IP 的节点使用出口段，保留已选的整条线路标签。节点测试结果按行 ID 和测试类型存放，结果清空后旧任务的写入失效。location 提供给输出表格和 rename 共用的入口/出口地区摘要及 IP 查询状态，查询代次防止旧结果覆盖生效配置。界面交互、进度和原生响应通过各模块端口连接。

性能测试由 `tcping`、`loss`、`url204`、`bandwidth` 组成；拓扑测试由 IP 地址检测（`entry`、`exit` 及地区识别）组成。入口与出口共用 Rust `probes/ip.rs` 和 TypeScript `testing/domain/presentation.ts` 的 IP 标准化、地址族识别、去重与结果视图：入口按地址族解析全部 A/AAAA 地址，出口独立探测 IPv4/IPv6 并使用程序内置的专用查询源与备用源。测试调度器按节点组装探针列表，Rust 对 `tcping`、`loss`、`entry` 直连执行，并让同组代理探针共享一次 `CoreProcess` 生命周期；单个探针内的双栈与查询源探测串行请求，实际网络请求数受节点并发设置约束。单项测试仍通过同一分组执行入口运行。

主界面外壳由 `app` 层在 `index.html` 组装：各业务模块提供工具栏操作与弹窗片段，output 拥有表格和空状态，app 拥有底部日志与任务状态。共享菜单只处理通用 DOM 交互，不读取节点、测试、导出或设置状态。完整布局及菜单行为见[主界面布局规范](main-ui.md)。

## 自动化规则

`npm run architecture` 使用 TypeScript Compiler API 解析工程配置、静态导入导出、类型导入、字面量动态导入和 Worker 入口。图中保留类型边，并分别检测文件与业务组的环。

| 规则 | 判断范围 |
| --- | --- |
| `layer-direction` | 各层正向依赖和应用入口 |
| `module-api` | 跨业务访问须经公开 API，应用组装可使用 `composition.ts` |
| `file-cycle` / `module-cycle` | 静态内部导入与 Worker 入口在两个粒度上的环 |
| `domain-purity` | domain 对 UI、data、core、特定平台包及可识别平台全局的引用 |
| `ui-infrastructure` / `data-direction` | UI 与适配器隔离，data 与 UI 依赖方向 |
| `ipc-entry` | Tauri 核心包导入及可识别的原生全局访问仅授予 `core/ipc/transport.ts` |
| `public-api-type` | 已导出的签名、类型参数、结构成员与可识别的私有命名类型或 DOM 类型 |
| `dynamic-dependency` / `worker-entry` | 要求可解析的字面量，Worker URL 由 app 组装 |
| `unresolved-internal` / `legacy-path` | 解析不到源码的内部导入和已淘汰的源码路径 |

规则报出发起文件、目标、规则与原因。违反规则时退出码非零。`npm run architecture:test` 覆盖允许行为与拒绝场景。`composition.ts` 是组装入口规则的固定组成部分。检查器未配置逐边白名单。

设置界面的公共行布局、摘要归属和弹窗滚动规范见 [设置界面规范](settings-ui.md)。检查限定于 TypeScript 工程可解析的源文件和语法。间接运行时调用、通过参数注入的回调、反射、复杂条件类型及匿名结构中的所有业务语义需要评审和测试。CSS 层叠及 HTML 片段另由构建和回归测试验证。Rust 依赖通过精确的模块可见性、编译和 Clippy 验证，文档中的 Rust 图根据代码引用核对。

`npm run test:settings` 构建前端并在无头 Microsoft Edge 中验证设置导航、交互、保存、恢复及发往业务模块的请求。`npm run test:ui` 运行设置和主界面浏览器回归。设置 `NODESIFT_BROWSER_CHANNEL=chrome` 可使用已安装的 Google Chrome。
