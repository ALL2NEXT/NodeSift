# 模块边界

## 公共入口

| 模块 | 业务 API | 应用组装方式 |
| --- | --- | --- |
| conversion | `convertText`、`convertSources`、`convertSourcesAsync`、`encodeProxyNode`、`detectSubscriptionInput` 及相应模型 | `createConversionRunner`、`mountConversion` |
| subscription | 并发计算、地址显示及订阅获取端口类型 | `mountSubscription` 接收应用注入的内容探测 |
| node | `createNodeCollection`、`createNodeRow`、行模型和语义去重 | `prepareNodeMaintenance` 在测试设置迁移前读取旧值 |
| rename | 三段线路名称生成、`RenameSettings`、批量 `renameNodes` | `prepareRename` 注入 node、testing、location 公开 API 与 URI 编码器 |
| testing | `assessNodeTestReadiness`、`TEST_KINDS`、IP 结果视图及测试结果读接口 | `mountTesting` 注入原生分组执行器 |
| location | 名称识别、地区码和查询视图 | `mountLocation` 注入地区查询与偏好读写 |
| import / export | 由应用接入各自的 `composition.ts` | `mountImport`、`mountExport` |
| output | 由应用接入 `composition.ts` | `mountOutput` 接收节点、地区及测试结果读方法 |
| settings | 由应用接入 `composition.ts` | `mountSettings` 连接应显示的设置面板 |

模块引用关系以 `api.ts` 为边界。应用入口通过各模块 `composition.ts` 注入具体存储、IPC、对话框及跨模块操作。Worker 入口由 `src/app/main.ts` 的静态 URL 注册到 `src/workers/conversion.worker.ts` 与 `src/workers/export.worker.ts`；转换 Worker 只通过 conversion API 完成输入识别、解析和编码，导出 Worker 只通过 export API 生成工作簿。

转换模块的 `domain/submorph.ts` 通过 `#submorph` 调用本地 WASM。Rust 适配器位于 `submorph/src/lib.rs`，只接受内存数据。桌面端仅在 Worker 实例化 WASM；主窗口重命名使用独立的纯 URI 投影模块，不加载 WASM 或 YAML 解析器。主窗口通过注入的 `encodeProxyNode` 更新名称，优先复用可用的原生 URI。应用保留来源、字段兼容性和去重逻辑，扩展格式通过解析器注册表的兼容路径处理。Worker 内的 Rust 适配器在完整 `Proxy` 存活时调用 Mihomo 原生 `proxy_map`，并生成分享链接。上游 `Proxy` 未实现 Serde，跨线程传递的是节点投影、各目标结果和不含原文的诊断，禁止把整个对象写入原生 IPC 或日志。测试只传送筛选后的单个 Mihomo `proxy` 映射。

### 转换诊断与测试配置

- `shared/model/target-semantics.ts` 按协议、目标、传输方式和选项值判断。URI 导出还检查编码器实际读取的字段。内部诊断中的 `origin` 区分 Submorph 与 NodeSift，`target` 区分 URI 和 Mihomo。有损转换 JSON 只汇总 URI 目标，实际导出结构见 [lossy-log.ts](../src/modules/export/domain/lossy-log.ts)。元数据、等价默认值和显式禁用的子参数保留分类，不计入有损字段。日志不写入认证冲突原值。
- `core/engine/profile.ts` 优先直接使用 submorph 生成的 Mihomo 原生 `proxy` 映射；只有 MASQUE、旧式兼容节点和缺失 native 映射时才走受限适配器。所有协议统一使用内置 Mihomo v1.19.36；内核无法无损表达字段时报内核不兼容，未知提供方参数保留在映射中并给出未验证诊断。无法保持转发约束时阻止代理测试，直连探测仍独立可用。
- 默认值核对位置见 `third_party/submorph/src/input/clash.rs`（Hysteria2 隐式 TLS）、`third_party/submorph/src/output/links.rs`（HTTP 伪装）及 Mihomo 各出站选项定义。
- `tests/target-semantics.test.mjs` 使用 18 个字段、16 组脱敏样例。原始日志已隐藏认证值，等值与冲突场景分别验证。样例为行为对照，不能替代真实节点连通性验证。

## 存储和写入

业务通过 `src/core/storage/preferences.ts` 持久化偏好。[应用启动](../src/app/main.ts) 先调用 `prepareNodeMaintenance` 和 `prepareRename`，再调用 `mountTesting`。前两步需要从旧测试设置读取带宽清洗阈值和 `linkType`，提前写入新结构会丢失迁移所需的字段。

| 所有者 | 当前键 | 读取与迁移 |
| --- | --- | --- |
| [node](../src/modules/node/data/settings.ts) | `nodesift.cleaning-settings`、`nodesift.node-cleaning-list-rules.v1` | 阈值和清洗规则分开保存。缺少新配置时读取旧带宽阈值、`nodesift.output-filter` 和 `nodesift.output-filter-enabled.v1`。旧白名单按可选全集取补集，转为要删除的协议或地区 |
| [rename](../src/modules/rename/data/settings.ts) | `nodesift.batch-rename-settings` | schema 6。保留直连简化、入口和出口类型、协议及编号。兼容 schema 2–5 的分组结构和更早的平铺字段 |
| [testing](../src/modules/testing/data/settings.ts) | `nodesift.node-test-settings` | schema 15。超时和时长按毫秒存储。各项并发为固定节点数，旧数据按启用的固定值、记忆值、适用的旧链路值、统一并发、默认值依次恢复 |
| [location](../src/modules/location/data/settings.ts) | `nodesift.entry-region-method`、`nodesift.exit-region-method`、`nodesift.entry-region-concurrency`、`nodesift.exit-region-concurrency` | 每侧一种查询方式和一个并发值。兼容旧方法列表与旧并发键。出口不接受 `NODE_NAME`，界面使用随包 GeoIP 数据库 |
| [output](../src/modules/output/data/preferences.ts) | `nodesift.output-table-column-widths.v2`、`nodesift.output-table-auto-fit-enabled.v1`、`nodesift.output-table-column-visibility.v1`、`nodesift.output-table-column-group-visibility.v1` | 自动列宽默认开启。列组关闭会覆盖组内单列的显示选择，保留单列偏好 |
| [subscription](../src/modules/subscription/data/settings.ts) | `nodesift.subscription-settings` | 固定并发、User-Agent、超时、重定向和证书验证偏好。TypeScript 与 Rust 共用 `src/shared/model/subscription-user-agents.json` |
| [settings](../src/modules/settings/data/preferences.ts) | `nodesift.settings-category` | 最近打开的一级分类。失效值回退到第一个分类 |

测试设置迁移时还要核对 [normalizeTestSettings](../src/modules/testing/domain/settings.ts)。schema 15 改用单次 204 探测，旧 `url204MeasurementTimeoutMs` 为数值且不等于旧默认值 1,000 时才覆盖 `url204TimeoutMs`。缺少有效配置时使用 5,000 毫秒。清洗阈值独立于网络超时。

## 跨模块状态

节点集合提供只读快照及显式的替换、删除、通用名称更新。批量命名由 rename 模块读取 node、testing 和 location 的公开 API，按入口、出口、整条线路分段生成名称。启用直连简化后，只对入口与出口分析均成功且出口 IP 匹配任一入口 IP 的节点使用出口段，保留已选的整条线路标签。节点测试结果按行 ID 和测试类型存放，清空结果或移除行时通过 `cancel_node_tests` 终止在途原生任务，旧任务的写入仍会失效。location 提供给输出表格和 rename 共用的入口/出口地区摘要及 IP 查询状态，查询代次防止旧结果覆盖生效配置；解析后的 GeoIP 数据库由应用状态缓存复用。界面交互、进度和原生响应通过各模块端口连接。

测试面板每次从当前列表启动一个探针。调度器接收单项或多项计划，结果立即写入 `testing`。应用把变更行 ID 交给 `output.scheduleRowUpdate`，只将入口、出口结果送往 `location` 的 IP 地区队列。清洗和重命名通过 `node` 的显式操作更新集合，不能从虚拟表格的可见 DOM 反推全部节点；XLSX/PNG 快照也由 output 从节点和列模型直接生成。探针调度与进程复用范围见 [IPC 契约](ipc-contracts.md)。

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
