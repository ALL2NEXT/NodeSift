# 第三方资源

Windows x64 打包资源位于 `src-tauri/resources/`。安装包原有资源清单在 `src-tauri/tauri.conf.json`。下面的哈希来自本机 `Get-FileHash -Algorithm SHA256`。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `sing-box.exe` | 73,135,104 | `99c256fba3f2b24f1edb145fb49cb714b69b15ff50a1702aca6452b9d5f62fa2` |
| `libcronet.dll` | 9,959,936 | `bcd93db9249e26738c7bbad5ea0f14d0889e4a74d5b1a47bd84f2a524981f6ff` |
| `SING-BOX-LICENSE.txt` | 808 | `bb3805862b583aee73ad6f7805ec634747a37257a637a3069857843f05ea589c` |
| `xray.exe` | 31,348,224 | `dcb96351c4b777b11faf459f93f6e070501f0d3d3515cfe790333fe0172932b7` |
| `geoip.dat` | 16,570,425 | `a6271d3c96361d96156e6d3f7cf1550ef21b00d2f951deb772f464db91e89ac5` |
| `geoip.dat.sha256sum` | 76 | `f441d2313347ffaf8a5638e41a1a94211ab26a9a336ff61df9caa6bf0d5e19c2` |
| `GEOIP-NOTICE.txt` | 641 | `8250a60fcd1e5686ad76b623289000ac777d39db99aaf57864ba8727bcb00bc4` |
| `GEOIP-LICENSE.txt` | 35,149 | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| `XRAY-LICENSE.txt` | 17,098 | `2684de17300e0a434686f1ec7f8af6045207a4b457a3fe04b2b9ce655e7c5d50` |

## sing-box

使用 [SagerNet 官方 v1.15.0-beta.4](https://github.com/SagerNet/sing-box/releases/tag/v1.15.0-beta.4) 的 [Windows amd64 压缩包](https://github.com/SagerNet/sing-box/releases/download/v1.15.0-beta.4/sing-box-1.15.0-beta.4-windows-amd64.zip)，SHA-256 为 `a0503c39f7a873322f4ecb053a74e18465bbc1fa13a397df2824dd984adea994`。使用原包中的可执行文件、Naive 所需的 libcronet.dll 和 LICENSE（改名为 SING-BOX-LICENSE.txt）。[对应源码](https://github.com/SagerNet/sing-box/tree/cabe4b2386ce26fac20e9309bc1e59d45e84170d) 使用 Go 1.27.5 构建。

## Xray

`xray.exe version` 返回 26.10.21 Custom、Go 1.27.0、`windows/amd64`。Chimera 的 `core/xray-core` Git 子模块锁定 `1b1647cd9ddf0abc34b981d4611fc03bcac1ca74`，本机标记为 `v26.10.21`，上游标签对应同一个提交。随包文件的 Go 元数据包含 `-trimpath`、`CGO_ENABLED=0` 和目标架构。使用下述命令对照构建时，生成二进制的 SHA-256 与随包文件一致。仓库附带 MPL 2.0 许可文本。上游发布记录见 [Xray-core v26.10.21](https://github.com/XTLS/Xray-core/releases/tag/v26.10.21)。

源码位于外层 Chimera 仓库。独立克隆 all2uri 即可使用随包二进制构建 Tauri 应用。在已初始化 `core/xray-core` 的 Chimera 工作区根目录，可以把对照构建输出到临时位置。

```powershell
git -C core/xray-core rev-parse HEAD
Push-Location core/xray-core
$env:CGO_ENABLED = '0'
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'
go build -trimpath -buildvcs=false '-ldflags=-s -w' -o (Join-Path $env:TEMP 'all2uri-xray-audit.exe') ./main
Pop-Location
Get-FileHash -Algorithm SHA256 (Join-Path $env:TEMP 'all2uri-xray-audit.exe')
```

## GeoIP

`GEOIP-NOTICE.txt` 记载下载日期为 2026-10-24，来源为 Loyalsoldier/v2ray-rules-dat，原记录的校验值与当前文件及 `geoip.dat.sha256sum` 一致。具体上游发布标签未记录。随包许可文本为 GPL 3，通知中含 MaxMind GeoLite2 归属。上游仓库说明生成流程使用 GeoLite2 Country CSV 及运营商 IP 数据。[Loyalsoldier v2ray-rules-dat 生成说明](https://github.com/Loyalsoldier/v2ray-rules-dat#规则文件生成方式)

```powershell
Get-ChildItem src-tauri/resources -File | Get-FileHash -Algorithm SHA256
& .\src-tauri\resources\sing-box.exe version
& .\src-tauri\resources\xray.exe version
go version -m .\src-tauri\resources\sing-box.exe .\src-tauri\resources\xray.exe
```

## 服务图标

`public/icons/services/` 中的 Google、Claude、Gemini、Meta、Perplexity、Netflix、Bilibili、DAZN、Max、YouTube、TikTok、Steam、Spotify 和 Wikipedia 图标来自 `simple-icons@16.39.0`。Simple Icons 项目采用 CC0；具体品牌图标的商标和使用状态以其[免责声明](https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md)为准。其余服务图标是本项目制作的简化识别标记。

来源：[Simple Icons 16.39.0](https://www.npmjs.com/package/simple-icons/v/16.39.0)，[项目许可](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md)。
