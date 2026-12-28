# NodeSift 重构与验证记录

## 2026-12-28 · 大输入、导出与原生生命周期优化

本轮针对启动体积、64 MiB 输入、大列表导出、GeoIP 分批查询、订阅内存和任务取消链路做收敛，保持现有协议转换与探测语义不变。

| 场景 | 原有开销 | 当前实现 |
| --- | --- | --- |
| 主窗口启动 | 重复包含约 1.8 MB 内联 WASM、YAML 和 QR 解析器，主包 2.86 MB | 纯 URI 投影与 WASM 解析拆分，QR 动态加载；主包约 205 KiB |
| 订阅响应 | Rust 无上限完整缓冲，前端完成后才检查预算 | 逐块限制 64 MiB，共享 64 MiB 在途缓冲预算，不超限才进入合并 |
| 本地 GeoIP | 每批 128 个 IP 重新读取并解析 16.6 MiB 数据库 | 按文件元数据缓存解析结果，IPv4/IPv6 使用整数前缀索引 |
| XLSX/PNG | 为全部行创建离屏 DOM，逐单元格读取计算样式 | 从节点与列模型直接生成快照，Excel 在 Worker 生成并设置单元格预算 |
| Mihomo 测试 | 无活跃进程后删除并重新解压 67 MiB 可执行文件 | 可执行文件缓存到桌面进程退出 |
| 输入与探测 | 主线程同步拆分 64 MiB 输入，探测后再次解析 | 输入识别移入 Worker，成功的远程探测结果在整批转换时复用 |
| 取消 | Worker 仅协作取消，测试清空只忽略晚到结果 | 250 毫秒后强制终止 Worker，节点测试通过请求 ID 终止原生任务 |

## 2026-12-28 · 大列表与节点测试

代码版本为 `b1c4712`，对照版本为 `632af69`。本次优化保留测试并发、超时和原生探测方式，主要改动在前端调度、地区查询和表格渲染。

| 场景 | 原有开销 | 当前实现 |
| --- | --- | --- |
| 滚动列表 | 每次行范围变化都重建可视区 | 复用重叠行和上下占位行，只创建新进入窗口的行 |
| 返回测试结果 | 每条结果触发进度文字更新并安排整表刷新 | 直接保存结果，按帧合并进度和已挂载行的刷新 |
| 自动列宽 | 在隐藏表中生成全部行 | 超过 200 行后均匀取样并加入较长文本的候选行，最多测量 35 行 |
| 地区摘要 | 按行 ID 反复扫描列表 | 名称识别复用地区索引，IP 查询每次从队列取最多 128 项 |
| 测试调度 | 每个节点重新生成参数和多个临时映射 | 每批准备参数，复用运行状态，以小型探针列表组装请求 |

### 本地对比

Windows 上使用无头 Edge、1,180 × 780 视口、10,000 条不同地址的模拟 Trojan 节点。模拟订阅返回相同输入，开启自动列宽。测试阶段按浏览器帧释放待处理的模拟 TCPing 响应，同时逐帧滚动两行。结束后跳到末行，核对序号 10,000 和预设延迟 18 毫秒。两版本各运行三轮，耗时取中位数。

| 观测项 | `632af69` | `b1c4712` |
| --- | ---: | ---: |
| 点击转换到首次列宽测量完成 | 10.28 秒 | 5.54 秒 |
| 模拟 TCPing 与同步滚动 | 9.84 秒 | 4.56 秒 |
| 自动列宽离屏测量的行数 | 10,000 | 33 |
| 测试与滚动阶段创建的 `tr` 数 | 12,366 | 754 |
| 测试进度文字写入次数 | 10,002 | 168 |

这些结果反映该机器上的前端工作量。回包节奏取决于浏览器帧率，未测真实网络吞吐、节点延迟或启动 Mihomo 的耗时。计时来自一次性本地实验，仓库回归测试验证行为，不以这些耗时作为通过条件。Excel 和 PNG 仍会为全部行生成快照。

### 回归验证

- [主窗口测试](../tests/browser/main-window.test.mjs) 用 350 行验证滚动复用、列宽取样和首尾行，用 24 行分批返回响应验证未变更行及最终进度。
- [模块状态测试](../tests/module-state.test.mjs) 验证 260 个地址按 128、128、4 分批，地区摘要复用索引，同时覆盖任务取消、移除节点及并发上限。
- 此版本本地通过 TypeScript 类型检查、架构检查、4 项架构测试、119 项 Node 测试、20 项浏览器测试、Rust 格式检查、Clippy 和 50 项 Rust 测试。运行命令见 [README](../README.md#代码检查)。完整浏览器回归使用 `npm run test:ui`。

## 2026-12-27 · Mihomo 迁移

`632af69` 将代理测试统一到从锁定源码构建的 Mihomo v1.19.36。sing-box 仍是输入配置格式。当前安装包不再分发旧的 Xray、sing-box 或 Cronet 运行资源。构建和来源核对见[第三方资源](third-party-resources.md)，探针组的执行范围见 [IPC 契约](ipc-contracts.md)。

## 历史归档

以下记录保留早期 all2uri 模块化重构的目录、测试结果和安装包哈希。当前工程结构见[架构](architecture.md)，当前构建命令见 [README](../README.md#windows-开发与构建)。

<details>
<summary>展开 all2uri 重构交付报告</summary>

基线提交为 `c75752a0a042d9801df7c02cee3828517a3bcca2`，all2uri 工作区最初干净。外层 Chimera 当时位于 `fc7938f8f44c72439a3ccfd53c1a89a449ae0e97`。源码、测试、文档和 CI 位于独立的 all2uri 仓库。

## 关键目录树

### 基线

```text
all2uri/
├── README.md, design-qa.md
├── index.html, vite.config.ts, tsconfig.json
├── package.json, package-lock.json
├── public/
├── src/
│   ├── main.ts, node-test.ts, styles.css
│   ├── ui/
│   │   ├── dom.ts, types.ts, status.ts, errors.ts, limits.ts
│   │   ├── conversion-controller.ts, import-controller.ts, subscription-fetcher.ts
│   │   ├── region-controller.ts, settings-store.ts, settings-navigation.ts
│   │   └── output-{actions,filter,layout,maintenance,options,table-view}.ts
│   ├── core/
│   │   ├── pipeline.ts, worker-client.ts, lossy-conversion-log.ts
│   │   ├── output-table-{snapshot,excel,png}.ts
│   │   ├── deduplication/, diagnostics/, encoders/, validation/
│   │   ├── input/, location/, model/, parsers/, testing/
│   │   └── subscription-import/{index,encode,native,text}.ts
│   └── workers/conversion.worker.ts
├── src-tauri/
│   ├── Cargo.toml, Cargo.lock, build.rs, tauri.conf.json
│   ├── capabilities/, icons/, resources/
│   └── src/{main,lib,node_test,region_lookup}.rs
└── tests/{conversion-pipeline,dual-core,subscription-import}.test.mjs
```

### 交付

```text
all2uri/
├── AGENTS.md, README.md, design-qa.md
├── index.html, vite.config.ts, tsconfig.json
├── package.json, package-lock.json
├── .github/workflows/checks.yml
├── docs/
│   ├── architecture.md, module-boundaries.md, dependency-graph.md
│   └── ipc-contracts.md, third-party-resources.md, refactor-report.md
├── public/
├── scripts/
│   ├── html-fragments.mjs
│   └── architecture/{check.mjs,rules.mjs,tests/boundaries.test.mjs}
├── src/
│   ├── app/{main.ts,styles.css,ui/}
│   ├── modules/
│   │   ├── conversion/
│   │   │   ├── api.ts, composition.ts, application/, data/, ui/
│   │   │   └── domain/{pipeline.ts,validation.ts,worker-messages.ts,input/,parsers/,encoders/}
│   │   ├── subscription/{api.ts,composition.ts,application/,domain/,ui/}
│   │   ├── node/{api.ts,composition.ts,application/,data/,domain/,ui/}
│   │   ├── testing/{api.ts,composition.ts,application/,data/,domain/,ui/}
│   │   ├── location/{api.ts,composition.ts,application/,data/,domain/,ui/}
│   │   ├── import/{composition.ts,data/,ui/}
│   │   ├── export/{composition.ts,application/,data/,domain/,ui/}
│   │   ├── output/{composition.ts,data/,domain/,ui/}
│   │   └── settings/{composition.ts,ui/}
│   ├── core/{desktop/,engine/,ipc/,storage/}
│   ├── shared/{model/,styles/,ui/,util/}
│   └── workers/conversion.worker.ts
├── src-tauri/
│   ├── Cargo.toml, Cargo.lock, build.rs, tauri.conf.json
│   ├── capabilities/, icons/, resources/
│   └── src/
│       ├── main.rs, lib.rs
│       ├── app/mod.rs
│       ├── modules/
│       │   ├── subscription/{commands,cancellation,model,service}.rs
│       │   ├── testing/
│       │   │   ├── commands.rs, coordinator.rs, model.rs
│       │   │   └── probes/
│       │   │       ├── {mod,tcping,url204,bandwidth,entry,exit,address,dns,samples}.rs
│       │   │       └── unlock/{mod,classification,http,services}.rs
│       │   ├── location/{commands,geoip,service}.rs
│       │   ├── file/commands.rs
│       │   └── capture/commands.rs
│       ├── infrastructure/
│       │   ├── engine/{mod,process,sing_box,xray}.rs
│       │   └── network/mod.rs
│       └── shared/{mod,command_error}.rs
└── tests/
    ├── conversion-pipeline.test.mjs, dual-core.test.mjs, subscription-import.test.mjs
    ├── export-and-html.test.mjs, ipc-contract.test.mjs, module-state.test.mjs
    └── fixtures/native-contract.json
```

业务归属、公开入口和持久化键见[架构](architecture.md)及[模块边界](module-boundaries.md)。重构前后的依赖图和完整文件图导出命令见[依赖图](dependency-graph.md)。

## 大文件迁移

以下行数包含空行。

| 基线文件 | 基线行数 | 交付位置 |
| --- | ---: | --- |
| `src/main.ts` | 661 | `app/main.ts` 122 行。输入、设置、测试、表格和清洗事件由业务入口绑定 |
| `src/node-test.ts` | 921 | testing 模型、六类计划、可用性、调度、设置迁移、表单及按钮。按钮面板 83 行 |
| `src/ui/output-table-view.ts` | 1,101 | output 表格渲染 272 行，列定义 311 行，测量热力图、地区单元格、列宽、可见性和筛选独立维护 |
| `src/ui/settings-store.ts` | 597 | node、location、output 的数据适配器。testing 保持自身设置归属，统一使用 `core/storage/preferences.ts` |
| `src/core/parsers/native-normalizer.ts` | 592 | conversion 的候选遍历、sing-box 和 Xray 适配器及共同字段处理 |
| `src/core/subscription-import/encode.ts` | 367 | conversion 的分协议编码器、查询字段、每次调用的字段跟踪，以及独立的兼容性分析 |
| `index.html` / `src/styles.css` | 710 / 2,564 | 入口 HTML 66 行，CSS 组装清单 16 行。模板和样式随业务维护 |
| `src-tauri/src/lib.rs` | 1,025 | 库入口 6 行，Tauri 组装 24 行。订阅、文件、截图、地区和测试实现进入相应模块 |
| `src-tauri/src/node_test.rs` | 1,515 | coordinator、模型、六类探针、共享 DNS/CDN/采样，以及双内核配置和进程管理 |
| `src-tauri/src/region_lookup.rs` | 431 | location 命令、GeoIP 解析和查询服务。远端缓存由 Tauri 状态注入 |

## 规则收敛和删除

- 删去没有生产调用者的 `subscription-import/native.ts`。其中的 sing-box/Xray 到 URI 直转与活动的 `ProxyNode` 链重复。删去旧入口中的 `toStandardUris`、`isUsableNode` 及 `extractSubscriptionNodeNames`。前两项旧 API 的测试已迁到生产分流、解析和编码入口，保有源输入、协议顺序、扩展字段和异常验证。
- 清除无调用者的批量编码、URI 枚举、诊断合并与旧节点测试文本格式化辅助函数。输出模块保留实际由表格使用的结果渲染。
- 同步和异步转换共享遍历、限流、去重和诊断。Clash 与 sing-box 配置共享协议别名，VMess 分享载荷与配置载荷共用基本字段映射。编码字段追踪限定于单次调用。
- 测试及订阅各自的计划复用并发执行器，User-Agent 预设由 TypeScript 与 Rust 共用。TXT、Excel、PNG 和 JSON 的 Rust 写入共享路径校验和文件写入，Excel 与 PNG 共用 Base64 解码和大小检查。
- 批量重命名及清洗向唯一节点集合提交变更。地区使用独立读模型，测试状态清空后会拦截旧任务的结果写入。定向修复 JSON 日志扩展名冲突。契约兼容性和新增命令见 [IPC 契约](ipc-contracts.md)。

## 实际验证

| 检查 | 基线 | 最终结果 |
| --- | --- | --- |
| `npm ci` | 已安装依赖可执行基线 | Windows 安装成功 |
| `npm run typecheck` | 随生产构建通过 | 通过 |
| `npm run architecture` | 采集 46 个文件和 167 条内部引用，文件级无环 | 124 个文件、13 个组、380 条内部引用，零违规、零文件和业务组循环 |
| `npm run architecture:test` | 本次新增 | 4 项通过 |
| `npm test` | 65 项通过 | 77 项通过，零失败、零跳过，含随包 Xray 配置及 XHTTP 本机流量测试 |
| `npm run build` | 通过 | 通过。生产 CSS 逐字节相同。生产 HTML 的 body 文本一致，完整文档仅比较时归一化换行、空白行及构建资源名 |
| Rust 格式 | 基线存在 rustfmt 差异 | `cargo fmt --all -- --check` 通过 |
| Rust Clippy | 本次使用的严格任务未在基线执行 | `cargo clippy --locked --all-targets -- -D warnings` 通过 |
| Rust 单元和集成用例 | Windows 17 项通过 | Windows 29 项通过，零跳过，含两套内核环回代理、启动失败及任务取消后回收 |
| Windows Tauri | 基线执行 Vite 和 Rust 构建测试 | 通过并生成 `all2uri_0.2.0_x64-setup.exe`，34.29 MiB |
| 发布版 WebView2 | 仅产物对照 | 隔离配置下验证实际 Worker、环回订阅及取消、表格筛选持久化、手动去重、TCPing、原生 UTF-8 导入和 JSON 写入、PNG 生成 |
| 第三方资源 | Git 基线与便携资源 | 校验 7 个文件的 SHA-256。Xray 由外层锁定源码重建，哈希相同 |

安装包 SHA-256 为 `704073c52b3fc2573e8b0d18f6454b98a513109276c0f71145f63f3792e7c3c4`。验证环境为 Windows 10 x64、Node.js 24.15.0 和 Rust 1.99.1。Vite 保留 ExcelJS 懒加载块体积提示，本机 Cargo 增量缓存报告硬链接降级为复制。

工作流 YAML 已解析，任务对应上表执行的本地检查。远端 GitHub Actions 运行待推送或 PR 触发。实机摄像头、屏幕捕获、原生对话框交互及依赖外部服务和节点的解锁、出口和远端地区查询未执行。双内核用例使用环回服务及固定配置；操作系统强制终止的回收范围未验证。

随包 sing-box 的构建提交和既有子模块锁定提交不同，随包版本及独立许可证副本仍缺少可核验来源。订阅 64 MiB 合并上限在前端检查，Rust 继续缓冲完整 HTTP 响应。详见[资源说明](third-party-resources.md)及[架构检查范围](module-boundaries.md)。

## 工程架构评分

评分为工程评审判断，每项满分 5。3 分表示已具备可维护基础。4 分表示模块约束、入口和验证基本成立。5 分要求边界自动化、端到端验证和依赖追溯均有完整证据。

| 维度 | 重构前 | 重构后 | 依据 |
| --- | ---: | ---: | --- |
| 顶层工程分类 | 2.0 | 4.5 | 两端分出组装、业务和基础层，HTML/CSS 随业务组织 |
| 业务模块划分 | 2.5 | 4.5 | 节点、地区、转换、测试及输出状态均有独立所有者 |
| 内部代码分层 | 2.5 | 4.0 | 构建、DOM、存储和原生适配与转换规则分离，复杂协议兼容性仍需场景测试 |
| 依赖与边界约束 | 2.0 | 4.5 | 有静态图、有环检测及公开接口限制，并记录动态调用覆盖范围 |
| 文件粒度与职责 | 2.0 | 4.0 | 原生与前端入口缩小，长的协议和解锁规则按职责集中 |
| 命名与目录一致性 | 2.5 | 4.5 | 路径、注册和文档围绕同一业务名组织 |
| 测试与自动化 | 3.0 | 4.5 | 迁移全部基线用例，补充契约、迁移及生命周期测试，接入 Windows CI |
| 长期维护与扩展 | 2.5 | 4.0 | 新能力有扩展点和约束，部分随包资源和外部运行验证仍待补证 |
| 合计 | 19.0 / 40 | 34.5 / 40 | |

</details>
