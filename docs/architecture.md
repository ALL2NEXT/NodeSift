# NodeSift 工程架构

NodeSift 是 Windows Tauri 2 应用。WebView 运行 TypeScript、原生 DOM 和 CSS，Web Worker 执行批量转换。Rust 负责原生 HTTP、测试内核、GeoIP、桌面文件和屏幕捕获。Vite 生产构建将业务 HTML 片段拼入入口并按 `src/app/styles.css` 中的顺序合并样式。Tauri 使用 `dist/` 和资源清单生成 NSIS 安装包。

| TypeScript 目录 | 职责 | 状态所有权 |
| --- | --- | --- |
| `app` | 初始化、注入依赖、连接转换结果与地区和表格刷新、工具栏及页面状态外壳 | 页面进度、日志、提示及主界面组装 |
| `modules/conversion` | 输入分流、预处理、格式识别、`ProxyNode`、校验、URI、诊断、Worker 客户端 | 当前转换批次、来源进度、取消信号 |
| `modules/subscription` | 请求参数、有效并发、请求 ID、取消、User-Agent 内容回退 | 持久化偏好和每次请求的回退状态 |
| `modules/node` | 节点语义身份、行 ID、集合、通用名称更新和手动清洗 | 唯一的节点行集合与清洗配置 |
| `modules/rename` | 重命名设置迁移、数据聚合、入口/出口/线路标签生成、三段名称组合和当前节点列表的重命名 | 重命名字段设置；节点集合仍由 node 持有 |
| `modules/testing` | 六类测试计划和可用性、并行任务、结果读接口、测试设置 | 各节点各测试的状态与结果 |
| `modules/location` | 名称地区、入口及出口查询优先级、GeoIP/API 调用和 IP 查询队列 | 节点地区码、两侧 IP 缓存及地区设置 |
| `modules/import` | 剪贴板、文本传入和拖放、二维码图像、摄像头与截图 | 输入文本及扫码会话 |
| `modules/export` | 当前节点列表的 DOM 快照、TXT、Excel、PNG、有损 JSON | 当前导出任务状态 |
| `modules/output` | 列配置、列宽、列投影、虚拟行、表头和汇总 | 节点列表投影和表格显示配置 |
| `modules/settings` | 设置窗口、分类导航和搜索 | 窗口导航选择 |
| `core` / `shared` | IPC 传输、桌面插件适配、存储和 Mihomo 配置适配。共享模型、公共样式及工具 | 模块通过各自的端口维护业务状态 |
| `workers` | 接收转换和取消消息，调用转换模块 API | Worker 内当前消息对应的中止控制器 |

## 统一转换

1. 导入 UI 调用 `detectSubscriptionInput`，区分 HTTP(S) 地址与本地片段。应用注入同一 Worker 给批次转换和订阅内容探测使用。
2. `conversion/domain/pipeline.ts` 的同步和异步入口推进同一个解析过程。异步入口在片段之间让出执行权，以处理 Worker 取消消息。
3. 注册表按既有顺序识别 Clash/mihomo、sing-box、VMess 及节点 URI。结构化适配器处理各自字段和多服务器、多用户或 WireGuard peer。VMess JSON 和 Base64 URI 共用基本协议字段归一化。
4. 标准化结果进入 `ProxyNode`。可选语义去重合并来源，随后校验及编码。分协议编码器使用每次调用独立的字段跟踪，兼容性分析从实际读取字段及节点扩展生成诊断。
5. 应用用转换结果替换节点集合，并触发地区识别。桌面转换显式关闭可选去重。手动清洗按已启用的清洗规则处理节点，并保留重复项中的第一行，包含无可导出 URI 的节点。

表格和 rename 共用 location 提供的节点地区摘要。rename 通过 node API 更新当前节点列表中的名称，并使用 app 注入的 conversion URI 编码操作；原始名称及解析诊断保留在节点行中。导出模块从表格获取对应的快照，完整渲染虚拟列表时使用临时离屏表格。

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

TypeScript 的 `core/engine/profile.ts` 优先直接使用 submorph 返回的原生 Mihomo proxy 映射，并结合 `target-semantics.ts` 判断内核兼容性。原生端只接收一个 `proxy` 对象，不保留核心类型或出站/端点双结构。测试前置条件与网络任务结果由不同状态表示。Rust 进程和临时配置由同一对象持有，作用域退出后回收。

新增输入格式时查找转换注册表。新增测试字段时同时查找测试计划、原生探针、IPC 及表格投影。新增持久化字段时在拥有该字段的业务中迁移，并补充历史数据用例。详见[模块边界](module-boundaries.md)、[依赖图](dependency-graph.md)、[IPC 契约](ipc-contracts.md)及[资源说明](third-party-resources.md)。
