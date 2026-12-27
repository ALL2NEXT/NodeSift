# NodeSift

[GitHub 仓库](https://github.com/ALL2NEXT/NodeSift) · [问题反馈](https://github.com/ALL2NEXT/NodeSift/issues)

**一站式代理节点处理工作台**<br>
All-in-One Proxy Node Studio

一站式代理节点处理工作台，集节点获取、解析转换、网络测试、筛选清洗、重命名与导出于一体。

NodeSift 是一款 Windows 桌面应用，用于收集、解析、转换、测试、筛选、重命名和导出代理节点。

## Submorph 转换核心

应用负责混合输入拆分、Base64 展开、订阅 URL 识别和下载。Web Worker 通过本地 WASM 调用 submorph 的 `parse`，仅从 `Config.proxies` 提取节点。每个节点直接携带 `mihomo::proxy_map` 生成的原生 Mihomo 配置，通过 URI 目标的 `proxy_link` 生成分享链接。重命名时更新链接片段，名称嵌在载荷中的 VMess 使用桌面编码器重新生成。

应用保留 VLESS 默认参数、Hysteria2 ALPN 和 UDP 的兼容性规则。测试配置优先直接使用 submorph 的原生 Mihomo 映射；仅 MASQUE、旧式输入、需要保留的无效行及桌面兼容编码器使用 NodeSift 的窄范围适配。未建模的提供方字段会传入 Mihomo，并由诊断明确标记为未经 NodeSift 语义验证。节点映射和链接含认证数据，不应写入日志、偏好设置或诊断文件。

## 获取依赖与构建

`third_party/` 下的 Mihomo、Submorph 和 Lucide 由 Git 子模块管理。Mihomo 默认锁定官方稳定版 `v1.19.36`；构建脚本按官方 `with_gvisor` 方式编译，并可根据子模块当前检出的 `Alpha`/`Beta` 分支生成对应版本标识。首次克隆可使用 `git clone --recurse-submodules https://github.com/ALL2NEXT/NodeSift.git`。已有工作区在拉取更新或切换分支后，请在仓库根目录运行以下第一条命令，同步到主仓库锁定的版本。

Windows x64 构建需要 Go 1.27.3、Rust stable、WASM 目标和对应版本的 wasm-bindgen。首次构建需要下载依赖。运行以下命令准备环境并验证转换核心。

```powershell
git submodule update --init
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
npm ci
npm run submorph:build
cargo clippy --manifest-path submorph/Cargo.toml --locked --target wasm32-unknown-unknown -- -D warnings
npm test
npm run test:ui
```

## 功能

### 输入与转换

- 输入框可混合填写多个 HTTP/HTTPS 订阅地址、本地节点 URI 和配置文本。
- 支持粘贴剪贴板、选择单个文本文件、拖入多个文件，以及从二维码图片、摄像头或全屏截图读取内容。
- 远程订阅支持自动识别或自定义 User-Agent；自动模式会在响应被拒绝或内容无法识别时尝试常见客户端标识。
- 支持 Base64 订阅、Clash/mihomo YAML、sing-box JSON 与 YAML、节点 URI、Markdown 链接和混合内容。
- 支持 TLS/Reality/ECH、WebSocket、gRPC、HTTPUpgrade、HTTP/2 等字段及 Shadowsocks 插件等参数的转换；能否保留取决于目标 URI 格式。
- 所有成功解析为 `ProxyNode` 的节点都会列出，状态标为完整、有损、配置无效或暂不支持编码；有损字段和编码诊断可通过状态提示查看。

节点 URI 转换支持：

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

### 测试、地区与维护

- 六项节点测试：TCPing、丢包率、204 URL、带宽、入口 IP 地址检测和出口 IP 地址检测。入口/出口分析可识别 Cloudflare、CloudFront、Fastly 和 Gcore 网段。
- 204 URL、带宽和出口分析通过随应用打包的 Mihomo 运行；204 使用 Mihomo 原生 Clash API 执行单次 URLTest，不增加预热、多次采样或备用地址。测试设置可调整地址、超时、并发及入口 DNS 查询方式，出口查询源由程序按地址族自动管理和故障切换。
- 入口与出口 IP 地址检测统一返回 IPv4/IPv6 地址列表、各地址族状态、IP 栈、地址数量和检测耗时；入口解析域名全部 A/AAAA 记录或直接识别字面量 IP，出口独立探测 IPv4/IPv6 并使用专用查询源及备用源，双栈查询源仅作补充。
- 入口地区支持节点名称、本地 GeoIP、远程 API 三选一；出口地区支持本地 GeoIP 或远程 API。识别只使用选中的方式；本地 GeoIP 固定使用随包内置的 `geoip.dat`，两侧并发默认 8。设置中的「关于」页集中展示应用版本、开源核心与内置资源信息。
- 输出表格可显示或隐藏列、拖动列宽，并按当前节点列表自动适配列宽；拓扑测试分组提供入口/出口 IP 栈列，多地址结果以首个地址加 `+N` 展示并可查看完整明细，完整地址列表随表格导出。
- 清洗是手动操作：按节点清洗规则删除测试不合格、指定协议/地区或重复的节点。转换过程不会自动去重；清洗适用于列表中的全部节点，包括无 URI 节点。
- 测试不合格按测试失败、TCPing/204 延迟超过阈值或带宽低于阈值判断；未测试和不具备对应测试条件的节点不会删除。默认阈值为 TCPing 1000 ms、204 URL 1000 ms、带宽 1 Mbps。
- 重命名规则可组合地区、入口/出口类型、节点协议和自动编号，并可简化直连节点名称。
- 复制和 `.txt` 导出只包含有 URI 的节点；`.xlsx` 和 `.png` 会包含当前节点列表及转换状态。列表、节点数量和可导出 URI 数量分别统计。
- 可导出当前列表中有损转换节点的 JSON 日志，包含未编码字段、诊断、节点地址及来源位置。配置和扩展字段递归脱敏，URI 和原始载荷会省略。

## 输入与资源上限

- 单批本地输入、解码后的内容和远程订阅内容合计最多 64 MiB；本地文件须为 UTF-8 文本。
- Base64 递归展开最多 16 层；预处理最多 10,000 个片段和 100,000 个节点。
- 文本、Excel 和 PNG 导出各自最多 64 MiB；二维码图片导入最多 64 MiB。

## 远程订阅与数据处理

- 订阅请求由 Rust 原生层发起，不受 WebView CORS 限制。输入中的远程订阅地址会直接拉取，默认 User-Agent 为自动识别。
- 界面默认超时 10 秒，最大重定向 5 次，并发默认为 10。所有并发设置范围统一为 1–512。实际并发取配置值和本批远程请求数中的较小值。超时可设为 1 秒以上，重定向可设为 0 次以上。
- 连接超时为 10 秒。TLS 证书验证选项名为“跳过证书验证”，当前界面默认勾选；取消勾选后会校验证书。
- 订阅 URL 和每一跳的重定向目标只限制为 HTTP/HTTPS。请求不会默认阻止本机、局域网或其他特殊用途地址；每次连接仍会解析并固定该跳的地址。请只导入可信的订阅地址。
- 本地配置在本机解析。远程地区 API 使用 `ipwho.is` 查询公开节点 IP，不会查询本机、局域网等特殊地址；关闭“远程 API”可避免发送节点 IP。
- 节点测试会按类型直接连接节点端口、解析入口 IP，或通过选定核心的节点代理连接测试目标。订阅地址历史不会保存；用户主动拉取订阅时，订阅服务器会收到请求地址和 User-Agent。
- 订阅 URL 中的用户名和密码用于 HTTP Basic Auth；跨源重定向不会转发这组认证信息。凭据会从显示地址中移除。

## 构建与测试

环境要求：

- Windows 10/11、WebView2 Runtime
- Node.js 24（与 CI 一致，支持直接执行测试引用的 TypeScript）
- Rust stable 和 Windows 构建工具链

安装依赖、开发预览、构建前端或构建 Windows NSIS 安装包：

```powershell
npm ci
npm run tauri:dev
npm run build
npm run tauri:build -- --ci -- --locked
```

安装包输出到 `src-tauri/target/release/bundle/nsis/`。运行测试：

```powershell
npm run typecheck
npm run architecture
npm run architecture:test
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

Tauri 构建会将 Submorph WASM 和 Mihomo 可执行文件嵌入 NodeSift.exe。节点测试时按需解压 `mihomo.exe` 到随机临时目录，并发任务共用同一内核文件，最后一个使用者退出时清理。GeoIP 和许可文件仍随安装包分发。详见[第三方资源](docs/third-party-resources.md)。

## 技术栈

Tauri 2、Rust/reqwest、TypeScript、Vite、Web Worker、`yaml` 和 ExcelJS。解析与转换在 Web Worker 中执行；订阅请求、节点测试和本地文件操作通过 Tauri 命令处理。

[架构](docs/architecture.md) · [模块边界](docs/module-boundaries.md) · [依赖图](docs/dependency-graph.md) · [IPC 契约](docs/ipc-contracts.md) · [重构和验证](docs/refactor-report.md)
