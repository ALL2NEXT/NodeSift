# 第三方资源

## 分发方式

| 内容 | 构建和运行位置 |
| --- | --- |
| Submorph 0.1.2 | [Rust 适配器](../submorph/Cargo.toml) 编译为 WASM，[浏览器加载器](../submorph/browser.js) 通过 Vite 内联二进制，桌面端在转换 Worker 中初始化 |
| Mihomo v1.19.36 | [Cargo 构建脚本](../src-tauri/build.rs) 调用 [Go 构建脚本](../scripts/build-engines.mjs)，Rust 通过 `include_bytes!` 把生成的 Windows amd64 可执行文件嵌入应用 |
| Lucide 1.96.0 | [图标脚本](../scripts/build-icons.mjs) 从 npm 锁定的 `lucide-static` 生成 `public/icons/ui.svg` |
| GeoIP 与许可文本 | [Tauri 资源清单](../src-tauri/tauri.conf.json) 包含 `geoip.dat`、GeoIP 声明和三份许可文件。`geoip.dat.sha256sum` 留在仓库供校验 |

## 资源文件校验

以下是 `src-tauri/resources/` 中六个文件在本地工作区的字节数和 SHA-256。版本、大小及许可展示见[关于页](../src/modules/settings/ui/settings-about.html)。以下校验值不适用于构建出的应用或安装包。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `MIHOMO-LICENSE.txt` | 35,823 | `230184f60bae2feaf244f10a8bac053c8ff33a183bcc365b4d8b876d2b7f4809` |
| `geoip.dat` | 16,570,425 | `a6271d3c96361d96156e6d3f7cf1550ef21b00d2f951deb772f464db91e89ac5` |
| `geoip.dat.sha256sum` | 76 | `f441d2313347ffaf8a5638e41a1a94211ab26a9a336ff61df9caa6bf0d5e19c2` |
| `GEOIP-NOTICE.txt` | 641 | `8250a60fcd1e5686ad76b623289000ac777d39db99aaf57864ba8727bcb00bc4` |
| `GEOIP-LICENSE.txt` | 35,149 | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| `SUBMORPH-LICENSE.txt` | 1,089 | `0bb00fdbd0102383c244a6cafa19d2f1957410e05557cf46a2a8afce537c6abd` |

## 源码与构建

`third_party/` 下的三个 Git 子模块默认浅克隆。上游地址见根目录 [.gitmodules](../.gitmodules)，具体提交由主仓库锁定。在仓库根目录运行 `git submodule status` 可核对当前检出版本，`git ls-tree HEAD:third_party` 显示主仓库锁定的提交。

- [Lucide 1.96.0](https://github.com/lucide-icons/lucide/tree/92e9f3192b35c5ef10375626234e68bf29afde52) 存放在 `third_party/lucide`，图标许可见该目录的 `LICENSE`。图标生成仍使用 npm 锁定的 `lucide-static`，升级时需同步核对两处版本。
- [Mihomo v1.19.36](https://github.com/MetaCubeX/mihomo/tree/v1.19.36) 存放在 `third_party/mihomo`，锁定提交 `d3dadabf36a8bc9b957f3b023e2b41d47cc17cd0`。`MIHOMO-LICENSE.txt` 从该提交的根目录 `LICENSE` 原样复制，采用 GPL-3.0。构建脚本按上游 `Makefile` 使用 `with_gvisor`、`-trimpath`、`-s -w` 和版本/构建时间注入；默认构建 Windows amd64 基线 `GOAMD64=v1`。
- [Submorph 0.1.2](https://github.com/Juwan-Hwang/submorph/tree/5b974c39fdd92257f7b4ce8ad3e14f7e6e366f9f) 的库源码、清单和说明存放在 `third_party/submorph`。随包 MIT 许可复制自该提交的 `LICENSE`。适配器禁用默认特性，不编译 CLI、Server 和 Fetch。`submorph/` 使用自己的 Cargo.lock。类型检查和测试前自动生成 WASM 及绑定，Vite 将其内联进前端资源。

桌面构建将 `mihomo.exe` 写入 Cargo 的 `OUT_DIR`，`npm test` 在 `core-build/` 单独编译测试副本。[进程管理](../src-tauri/src/infrastructure/engine/process.rs) 按需将内嵌文件释放到临时目录。并发探针共享这份文件，各节点组独立启动进程并写入临时配置。正常释放时先终止和等待子进程，再移除配置目录，最后一个引用释放时回收内核目录。

构建脚本根据子模块标签或 `Alpha`、`Beta` 分支推导版本，默认取提交时间作为构建时间。`MIHOMO_VERSION`、`MIHOMO_BUILDTIME` 和 `GOAMD64` 可覆盖相应值。核对源码时以锁定提交为准。

## GeoIP

`GEOIP-NOTICE.txt` 记载下载日期为 2026-10-24，来源为 Loyalsoldier/v2ray-rules-dat，原记录的校验值与当前文件及 `geoip.dat.sha256sum` 一致。具体上游发布标签未记录。随包许可文本为 GPL 3，通知中含 MaxMind GeoLite2 归属。上游仓库说明生成流程使用 GeoLite2 Country CSV 及运营商 IP 数据。[Loyalsoldier v2ray-rules-dat 生成说明](https://github.com/Loyalsoldier/v2ray-rules-dat#规则文件生成方式)

在仓库根目录核对资源清单和数据库校验文件。

```powershell
Get-ChildItem src-tauri/resources -File | Get-FileHash -Algorithm SHA256
$expected = ((Get-Content src-tauri/resources/geoip.dat.sha256sum -Raw).Trim() -split '\s+')[0]
$actual = (Get-FileHash src-tauri/resources/geoip.dat -Algorithm SHA256).Hash
if ($actual -ne $expected) { throw "geoip.dat 校验失败" }
```
