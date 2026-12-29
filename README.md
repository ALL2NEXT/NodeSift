# NodeSift

[GitHub 仓库](https://github.com/ALL2NEXT/NodeSift) · [问题反馈](https://github.com/ALL2NEXT/NodeSift/issues)

NodeSift 是一款面向 Windows x64 的代理节点处理工具。它可以合并订阅和本地输入，逐项测试节点，按规则清洗、重命名并导出结果。解析与转换由本地 Submorph WASM 完成，代理测试使用随包构建的 Mihomo。

## 快速上手

**开始新一轮转换会清空上一批节点和测试结果。** 需要保留的内容请先导出。

1. 点击「导入节点」，从剪贴板、文件或二维码导入；空状态也可直接选择来源。读取后会立即开始转换，文件还可拖放到导入入口。转换期间工具栏会显示「取消处理」。
2. 在「性能测试」中选择 TCPing、丢包率、204 延迟或带宽速度。在「拓扑测试」中选择入口分析或出口分析。每次操作针对当前列表中的全部节点。
3. 在「设置 → 节点清洗」配置删除规则，再执行「清洗 → 批量清洗」。需要按地区命名时，先完成入口和出口分析，再按「设置 → 重命名规则」的预览执行「重命名」。
4. 在「导出」中选择 URI、表格或日志。即使某行没有可导出的 URI，也可以在表格中查看它的转换状态和测试结果。

## 输入与转换

- 剪贴板、文件和二维码内容可混合包含多个 HTTP/HTTPS 订阅地址、本地节点 URI 和配置文本。
- 支持剪贴板快捷导入、选择单个文本文件、拖入多个文件，以及从二维码图片、摄像头或全屏截图读取内容。
- 远程订阅支持自动识别或自定义 User-Agent；自动模式会在响应被拒绝或内容无法识别时尝试常见客户端标识。
- 支持 Base64 订阅、Clash/mihomo YAML、sing-box JSON 与 YAML、节点 URI、Markdown 链接和混合内容。
- 输入识别在转换 Worker 中完成，64 MiB 文本的 Base64 展开和 URI 分割不会阻塞主窗口。
- 支持 TLS/Reality/ECH、WebSocket、gRPC、HTTPUpgrade、HTTP/2 等字段及 Shadowsocks 插件等参数的转换；能否保留取决于目标 URI 格式。
- 列表保留已解析的节点。悬停「转换状态」可查看有损字段和编码诊断。

### 如何看转换状态

| 状态 | 含义 |
| --- | --- |
| 完整 | 已生成 URI，未发现需要报告的转换损失 |
| 有损 | 已生成 URI，部分配置无法完整表达。导出前可查看诊断 |
| 配置无效 | 节点必要字段或参数未通过校验 |
| 暂不支持编码 | 无法生成独立分享链接，例如节点依赖其他代理 |

### 协议支持

| 协议 | 输出 URI | 代理连接测试 |
| --- | --- | --- |
| SOCKS、SOCKS5 | `socks5://` | 支持 |
| SOCKS4 | `socks4://` | 不支持（Mihomo 无 SOCKS4 出站） |
| SOCKS4a | `socks4a://` | 不支持（Mihomo 无 SOCKS4a 出站） |
| Shadowsocks | `ss://` | 支持 |
| ShadowsocksR | `ssr://` | 支持 |
| VMess | `vmess://` | 支持（不含 XHTTP） |
| VLESS | `vless://` | 支持（含 XHTTP、VLESS encryption、REALITY MLKEM） |
| Trojan | `trojan://` | 支持（不含 XHTTP） |
| Hysteria 1 | `hysteria://` | 支持 |
| Hysteria 2 | `hysteria2://`（接受 `hy2://` 输入） | 支持 |
| TUIC | `tuic://` | 支持 |
| AnyTLS | `anytls://` | 支持 |
| NaiveProxy | `naive+https://` | 支持 |
| WireGuard | `wireguard://` | 支持（含多 peer、AmneziaWG） |
| MASQUE | `masque://` | 支持 Cloudflare WARP 配置（Mihomo HTTP/2） |

HTTP/HTTPS 顶层地址只作为远程订阅地址处理，不会转换成 HTTP 代理 URI；Clash/mihomo 配置中的 HTTP 代理节点仍可导入和测试。Clash/mihomo 配置还支持 SSR、Snell、Mieru、SSH、HTTP、ShadowQUIC、GOST Relay、Sudoku、TrustTunnel、OpenVPN、Tailscale、ZeroTier 和 EasyTier 等 Mihomo 协议类型；能否导出 URI 取决于目标格式。

上表中的 URI 转换支持与节点测试支持是两项能力。TCPing 和丢包率检测需要有效服务器地址和端口，入口分析需要有效服务器地址；204 URL、带宽和出口分析需要可用的 Mihomo 配置。不满足某项条件的节点会标记为“不具备条件”，不会计入网络测试失败。

代理测试统一使用内置 Mihomo v1.19.36。Mihomo 当前无法无损表达的能力，包括 SOCKS4/SOCKS4a、TLS fragment/record_fragment、TLS 版本上下限、gRPC multiMode/authority、REALITY spiderX/mldsa65Verify/key_share、VMess/Trojan XHTTP、QUIC 传输、证书公钥指纹和非 Cloudflare MASQUE，会明确判定为内核不兼容并阻止代理测试，不会静默丢弃关键参数。节点连接失败则作为网络测试错误单独返回。

## 测试与地区识别

下表列出首次使用的默认值。并发指同一测试最多同时处理的节点数，实际数量不超过本批节点数。不同测试可同时运行，同一项在完成前不能重复启动。

取消转换会先通知 Worker 协作停止，250 毫秒内未返回则直接终止 Worker。重新导入或清空测试结果时，前端通过 `cancel_node_tests` 终止仍在本机运行的节点测试和 Mihomo 进程。

| 菜单项 | 执行方式 | 默认并发 | 默认参数 |
| --- | --- | ---: | --- |
| 测试 TCPing 延迟 | 直接连接服务器端口 | 30 | 超时 2 秒 |
| 测试丢包率 | 统计 TCP 连接失败或超时的比例 | 30 | 10 次，间隔 100 毫秒，每次超时 1.5 秒 |
| 测试 204 延迟 | Mihomo Clash API 执行一次 URLTest | 30 | 超时 5 秒，不预热 |
| 测试带宽速度 | 通过代理并行下载 | 3 | 每节点 4 路，预热 1 秒后采样 3 秒 |
| 入口分析 | 解析服务器域名或识别 IP 字面量 | 30 | 系统 DNS，超时 5 秒，重试 0 次 |
| 出口分析 | 通过代理分别查询 IPv4 和 IPv6 | 30 | 每个地址族每轮超时 10 秒，重试 0 次 |

- **入口与出口**分别显示地址、IP 栈、地区和类型。多地址时表格显示首个地址和 `+N`，悬停查看明细。入口 DNS 解析成功只能说明查到了地址。出口查询按地址族切换备用源，一侧失败时仍可显示另一侧结果。
- **地区**默认按原始节点名称识别入口，按内置 GeoIP 数据库识别出口。入口也可切换到本地 GeoIP 或远程 API，出口也可切换到远程 API。每侧只使用所选方式，查询并发默认各为 8。
- **类型**依据内置网段表判断。原生层可识别 Cloudflare、CloudFront、Fastly 和 Gcore，表格把已检测的结果归为「CF」或「非CF」。成功返回地址结果但未执行类型检测时，已开启的类型列显示「未检测」。
- **大列表**超过 200 行时只渲染可视区和缓冲区。自动列宽最多测量 35 行，个别长内容可能被截断，可拖动表头分隔线调整。测试结果按帧刷新，滚动到屏幕外的节点时会读取最新值。

## 清洗、重命名与导出

转换保留重复行。「清洗」菜单可以单独执行一条规则，也可按设置中的勾选项执行批量清洗。批量清洗依次处理指定协议或地区、已启用的测试规则、重复节点。名单中勾选的是**要删除的项**。去重按节点语义比较，保留剩余列表中每组的第一行。

测试规则会删除对应测试失败或未达标的节点。默认条件为 TCPing 延迟大于 1,000 毫秒、丢包率大于 10%、204 延迟大于 1,000 毫秒、平均带宽低于 1 Mbps。等于阈值时保留。未测试、测试中和「不具备条件」不会触发对应的测试清洗规则，仍可能命中其他规则。

重命名可组合入口和出口地区、CF 标签、协议和编号。开启直连简化后，如果入口和出口都检测成功且有相同 IP，则省略入口段。重命名保留原始名称，并重新生成可导出的链接。

| 导出方式 | 包含的内容 |
| --- | --- |
| 复制 URI / TXT | 仅包含有 URI 的节点，一行一条 |
| XLSX | 当前列表的全部行及已显示的列。IP 明细、转换诊断等可在相应单元格批注中查看 |
| PNG | 按表格显示内容生成图片。图片不包含悬停提示，尺寸过大时会缩放或提示无法导出 |
| 详细运行日志 | 将日志面板当前内容保存为 TXT |
| 有损转换日志 | JSON 汇总 URI 转换诊断，列出有损节点、来源、地址及未编码字段。对已识别的敏感字段脱敏并省略 URI 和原始载荷 |

表格导出直接从节点和列模型生成，不再临时创建整张 DOM 表；XLSX 在独立 Worker 中生成。为避免单次导出占满内存，XLSX 最多 500,000 个单元格，PNG 最多 300,000 个单元格；超过上限时请缩小列表或改用 TXT。只需要分享链接时优先使用 TXT。URI 可能包含认证信息，分享日志前也请检查节点名称、服务器地址和来源。

## 输入与资源上限

- 剪贴板、拖放合并内容和单个 UTF-8 文件上限为 64 MiB。本地内容和纳入转换的订阅正文共用 64 MiB 预算，剩余不足 1 MiB 时跳过远程拉取。原生层按块限制单个订阅响应不超过 64 MiB，所有在途响应还共享 64 MiB 缓冲预算；超限响应不会进入转换。
- 预处理限制单个解码片段为 64 MiB、Base64 递归为 16 层，每个来源最多展开 10,000 个片段。整批最多解析 100,000 个节点。
- TXT、XLSX、PNG 和 JSON 每个文件最多 64 MiB。PNG 还受单边 32,000 像素、总计 6,400 万像素的缩放限制。二维码图片导入最多 64 MiB。

## 远程订阅与数据处理

- 订阅请求由 Rust 原生层发起，不受 WebView CORS 限制。输入中的订阅地址经规范化、去重后拉取，下载内容中的 HTTP(S) 地址不会触发递归订阅，默认 User-Agent 为自动识别。
- 界面默认超时 10 秒，最大重定向 5 次，并发默认为 10。订阅、测试节点和地区查询的并发范围为 1–512。订阅实际并发取配置值和本批远程请求数中的较小值。超时可设为 1 秒以上，重定向可设为 0 次以上。
- 连接超时为 10 秒。界面默认勾选「跳过证书验证」。如需校验订阅服务器的证书和主机名，请在「设置 → 远程订阅」取消勾选。
- 订阅 URL 和每一跳的重定向目标只限制为 HTTP/HTTPS。请求不会默认阻止本机、局域网或其他特殊用途地址；每次连接仍会解析并固定该跳的地址。请只导入可信的订阅地址。
- 本地配置在本机解析。选择「远程 API」时，地区查询会把公网 IP 发送到 `ipwho.is`。选择名称匹配或本地 GeoIP 可避免向该服务发送 IP。选择本地 GeoIP 时，域名仍需先解析为 IP。
- 节点测试会按类型直接连接节点端口、解析入口 IP，或通过 Mihomo 代理访问测试目标。默认 204 目标为 Google，带宽目标为 Cloudflare，出口查询使用 ipify 和 icanhazip。订阅地址历史不会保存；用户主动拉取订阅时，订阅服务器会收到请求地址和 User-Agent。
- 订阅 URL 中的用户名和密码用于 HTTP Basic Auth；跨源重定向不会转发这组认证信息。显示地址只保留协议、主机和是否存在路径/查询参数，日志和表格不会写入 URL 用户名、路径令牌或查询值。

## Windows 开发与构建

需要 Windows x64、WebView2 Runtime、Visual Studio C++ 构建工具和 Windows SDK。仓库的 [Windows CI](.github/workflows/checks.yml) 使用 Node.js 24、Go 1.27.3、Rust stable 和 wasm-bindgen CLI 0.2.130。

首次克隆可使用 `git clone --recurse-submodules https://github.com/ALL2NEXT/NodeSift.git`。已有工作区在拉取或切换分支后，先同步 Git 子模块。以下命令均在 NodeSift 根目录执行。

```powershell
git submodule update --init
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
npm ci
npm run submorph:build
npm run tauri:dev
```

`tauri:dev` 会自动启动 Vite 并监听 1420 端口，再启动桌面调试窗口。直接运行 `npm run dev` 只提供前端开发服务。首次启动前需要生成 WASM 绑定，修改 Rust 转换适配器后也需要重新执行 `npm run submorph:build`。

| 任务 | 命令 |
| --- | --- |
| 构建前端到 `dist/` | `npm run build` |
| 校验主包不包含 Worker 专用 WASM/YAML | `npm run bundle:check` |
| 构建 Windows NSIS 安装包 | `npm run tauri:build -- --ci -- --locked` |
| 运行设置窗口回归 | `npm run test:settings` |
| 运行主窗口和设置窗口回归 | `npm run test:ui` |

安装包输出到 `src-tauri/target/release/bundle/nsis/`。浏览器回归在 Windows 默认使用已安装的 Edge，可用 `$env:NODESIFT_BROWSER_CHANNEL = "chrome"` 切换到 Chrome。CI 运行完整的主窗口和设置窗口回归，并上传 Windows NSIS 安装包 artifact。

### 代码检查

`npm run typecheck` 和 `npm test` 会自动构建 WASM。后者还会从子模块源码编译测试用 Mihomo。首次构建需要下载依赖。

```powershell
npm run typecheck
cargo fmt --manifest-path submorph/Cargo.toml --all -- --check
cargo clippy --manifest-path submorph/Cargo.toml --locked --target wasm32-unknown-unknown -- -D warnings
npm run architecture
npm run architecture:test
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

## 更多文档

- [工程架构](docs/architecture.md) · [模块边界与设置迁移](docs/module-boundaries.md) · [依赖图](docs/dependency-graph.md) · [IPC 契约](docs/ipc-contracts.md)
- [主界面](docs/main-ui.md) · [设置界面](docs/settings-ui.md) · [界面验收](design-qa.md)
- [第三方资源与构建来源](docs/third-party-resources.md) · [重构与性能验证记录](docs/refactor-report.md)
