# NodeSift 工程架构

NodeSift 是 Windows x64 上的 Tauri 2 应用。WebView2 运行 TypeScript、原生 DOM 和 CSS，Web Worker 执行输入识别、批量转换和 XLSX 生成。Rust 负责原生 HTTP、测试内核、GeoIP、桌面文件和屏幕捕获。Vite 生产构建将业务 HTML 片段拼入入口并按 `src/app/styles.css` 中的顺序合并样式。Tauri 使用 `dist/` 和资源清单生成 NSIS 安装包。

| TypeScript 目录 | 职责 | 状态所有权 |
| --- | --- | --- |
| `app` | 初始化、注入依赖、连接转换结果与地区和表格刷新、工具栏及页面状态外壳 | 页面进度、日志、提示及主界面组装 |
| `modules/conversion` | 输入分流、预处理、格式识别、`ProxyNode`、校验、URI、诊断、Worker 客户端 | 当前转换批次、来源进度、暂停/继续与终止信号 |
| `modules/subscription` | 请求参数、有效并发、请求 ID、取消、User-Agent 内容回退 | 持久化偏好和每次请求的回退状态 |
| `modules/node` | 节点语义身份、行 ID、集合、通用名称更新和手动清洗 | 唯一的节点行集合与清洗配置 |
| `modules/rename` | 重命名设置迁移、数据聚合、入口/出口/线路标签生成、三段名称组合和当前节点列表的重命名 | 重命名字段设置；节点集合仍由 node 持有 |
| `modules/testing` | 六类测试计划和可用性、并行任务、结果读接口、测试设置 | 各节点各测试的状态与结果 |
| `modules/location` | 按名称识别地区、入口及出口的查询方式、GeoIP/API 调用和 IP 查询队列 | 节点地区码、两侧 IP 缓存及地区设置 |
| `modules/import` | 剪贴板、文件和拖放直导、二维码图像、摄像头与截图 | 待转换内容及扫码会话 |
| `modules/export` | 表格快照、URI 复制、TXT、Worker Excel、PNG、运行日志和有损转换 JSON | 当前导出任务状态 |
| `modules/output` | 列配置、列宽、列投影、虚拟行、表头和直接导出快照 | 节点列表投影和表格显示配置 |
| `modules/settings` | 设置窗口、分类导航和搜索 | 窗口导航选择 |
| `core` / `shared` | IPC 传输、桌面插件适配、存储和 Mihomo 配置适配。共享模型、公共样式及工具 | 模块通过各自的端口维护业务状态 |
| `workers` | 接收识别、转换、取消和 XLSX 生成消息，调用业务 API | Worker 内当前消息对应的中止控制器 |

## 从输入到节点行

1. [输入识别](../src/modules/conversion/domain/input/split-input.ts) 在主窗口展开输入，分离本地内容和规范化后的 HTTP(S) 订阅地址。相同订阅地址只拉取一次。下载正文中的 HTTP(S) 地址不会触发下一轮下载。
2. [转换会话](../src/modules/conversion/application/session.ts) 先重置旧结果，按来源处理拉取、取消、容量和错误。输入识别、订阅内容探测和整批转换使用同一个 Worker 工厂；成功探测的转换结果在整批转换时直接复用。每次调用创建独立 Worker，收到结果或出错后终止；取消后 250 毫秒仍未协作停止时强制终止。转换 API 默认按语义去重，桌面会话显式传入 `deduplicate: false`，保留后续手动清洗所需的原始行。
3. Worker 调用 `convertSourcesAsync`，与同步转换共用 [pipeline.ts](../src/modules/conversion/domain/pipeline.ts) 的解析步骤，在片段之间处理取消。每个来源单独预处理，整批共享节点数上限。
4. [解析入口](../src/modules/conversion/domain/parsers/registry.ts) 对 URI 逐条处理，对结构化配置按片段处理。[Submorph 适配器](../submorph/src/lib.rs) 在本地 WASM 内调用解析库，提取 `Config.proxies`，生成 Mihomo 映射和分享链接。桌面端只在 Worker 中初始化 WASM。
5. [转换适配层](../src/modules/conversion/domain/submorph.ts) 直接投影符合条件的简单链接，其他输入结合兼容解析器保留来源、扩展字段和逐行诊断。随后按 `ProxyNode` 校验并编码。URI 能否导出和 Mihomo 能否测试分别判定，无法编码的节点仍可保留在表格中。
6. `app/main.ts` 把结果交给 `node` 替换行集合，再触发地区识别。重命名通过注入的 `encodeProxyNode` 更新链接，保留原始名称和诊断。可复用的原生链接会更新名称片段，VMess 名称嵌在载荷中，改名后重新编码。

## 从测试到列表刷新

- [调度器](../src/modules/testing/application/scheduler.ts) 每批准备一次测试参数，按节点检查前置条件。每项测试有独立的固定并发数。界面每次启动一项，调度 API 也接受多项，组合执行时取各项并发数的最小值。
- [原生协调器](../src-tauri/src/modules/testing/coordinator.rs) 接收同一节点的探针组。直连探针无需代理，组内代理探针串行使用同一个 Mihomo 进程。并发节点可以共享解压出的内核文件，每个节点组各自启动进程。详见 [IPC 契约](ipc-contracts.md)。
- `testing` 按行 ID 和探针种类保存结果。移除行会删除对应状态，导入新批次会使旧任务的写入失效，并通过 `cancel_node_tests` 终止在途原生请求和 Mihomo 进程。
- [地区服务](../src/modules/location/application/service.ts) 为按原始名称识别的地区建立索引，表格和重命名共同读取。只有入口和出口结果需要安排 IP 地区查询。待查询地址按方向和 IP 去重，每批最多取 128 项，再按入口和出口分别调用查询端口。
- [表格](../src/modules/output/ui/table.ts) 只为已挂载的变更行安排刷新。滚动和行更新共用动画帧，整表刷新优先。进度显示另外按帧合并，任务完成时立即写入最终状态。设置、列或节点集合变化可触发完整视口刷新；导出从节点和列模型直接生成快照，不为整表创建离屏 DOM。
- 普通浏览复用虚拟行，自动列宽对大列表抽样。XLSX 和 PNG 从节点与列模型直接生成快照，不再创建整表离屏 DOM；Excel 工作簿由独立 Worker 生成，并受单元格预算约束。URI 和日志导出无需表格快照。

主界面采用顶部操作工具栏、中央全宽表格和底部折叠日志/状态栏。业务操作仍由各自模块管理，公共菜单只提供键盘、焦点和视口定位等 DOM 交互。导入、设置和二维码使用原生 dialog。布局约束与浏览器验证范围见 [主界面布局规范](main-ui.md)。

## 原生模块

| Rust 目录 | 职责 |
| --- | --- |
| `app` | Tauri 初始化、命令注册、插件和状态注入 |
| `modules/subscription` | HTTP(S) 订阅、逐跳重定向、认证、UA 策略和请求取消 |
| `modules/testing` | 请求和结果模型、调度及六类探针 |
| `modules/location` | 请求调度、GeoIP 解析、适用地址校验、API 查询和缓存 |
| `modules/file` / `modules/capture` | 路径与大小校验、文件读写、窗口隐藏及显示与截图编码 |
| `infrastructure/network` | DNS 解析、地址绑定 HTTP 客户端和响应读取 |
| `infrastructure/engine` | Mihomo 最小配置封装、环回进程及临时目录生命周期 |
| `shared` | IPC 错误序列化 |

[测试配置生成器](../src/core/engine/profile.ts) 先校验节点和目标字段语义，再优先复用 Submorph 返回的 Mihomo 映射，缺少映射时尝试桌面适配器。每个代理探针只传一个 `proxy` 对象。未知提供方字段可随原生映射传入，诊断标注其语义未经验证。配置和分享链接可能包含认证信息，不能作为日志或偏好值写入。

新增输入格式时查找转换注册表。新增测试字段时同时查找测试计划、原生探针、IPC 及表格投影。新增持久化字段时在拥有该字段的业务中迁移，并补充历史数据用例。详见[模块边界](module-boundaries.md)、[依赖图](dependency-graph.md)、[IPC 契约](ipc-contracts.md)及[资源说明](third-party-resources.md)。
