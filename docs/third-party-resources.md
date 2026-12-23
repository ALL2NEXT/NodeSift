# 第三方资源

Windows x64 打包资源位于 `src-tauri/resources/`。安装包原有资源清单在 `src-tauri/tauri.conf.json`。下面的哈希来自本机 `Get-FileHash -Algorithm SHA256`。

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `libcronet.dll` | 9,959,936 | `bcd93db9249e26738c7bbad5ea0f14d0889e4a74d5b1a47bd84f2a524981f6ff` |
| `SING-BOX-LICENSE.txt` | 808 | `bb3805862b583aee73ad6f7805ec634747a37257a637a3069857843f05ea589c` |
| `geoip.dat` | 16,570,425 | `a6271d3c96361d96156e6d3f7cf1550ef21b00d2f951deb772f464db91e89ac5` |
| `geoip.dat.sha256sum` | 76 | `f441d2313347ffaf8a5638e41a1a94211ab26a9a336ff61df9caa6bf0d5e19c2` |
| `GEOIP-NOTICE.txt` | 641 | `8250a60fcd1e5686ad76b623289000ac777d39db99aaf57864ba8727bcb00bc4` |
| `GEOIP-LICENSE.txt` | 35,149 | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| `XRAY-LICENSE.txt` | 17,098 | `2684de17300e0a434686f1ec7f8af6045207a4b457a3fe04b2b9ce655e7c5d50` |

## 源码与构建

- [sing-box v1.15.0-beta.4](https://github.com/SagerNet/sing-box/tree/v1.15.0-beta.4) 存放在 `third_party/sing-box`。Naive 依赖的 libcronet.dll 和许可来自[官方 Windows amd64 包](https://github.com/SagerNet/sing-box/releases/download/v1.15.0-beta.4/sing-box-1.15.0-beta.4-windows-amd64.zip)，压缩包 SHA-256 为 `a0503c39f7a873322f4ecb053a74e18465bbc1fa13a397df2824dd984adea994`。
- [Xray-core v26.10.21](https://github.com/XTLS/Xray-core/tree/1b1647cd9ddf0abc34b981d4611fc03bcac1ca74) 存放在 `third_party/xray-core`。
- [Xform](https://github.com/ALL2NEXT/xform/tree/c97dd96ba26b35e64a01749202a82adc1e0a0fc2) 的库源码、清单和说明存放在 `third_party/xform`。适配器 `xform/` 使用自己的 Cargo.lock。类型检查和测试前自动生成 WASM 及绑定，Vite 将其内联进前端资源。

Cargo 通过 `scripts/build-engines.mjs` 编译两个 Windows amd64 内核到 OUT_DIR，Rust 使用 include_bytes! 嵌入内核和 libcronet。npm test 在 core-build 下独立构建测试用内核。这些生成文件均无需提交。

## GeoIP

`GEOIP-NOTICE.txt` 记载下载日期为 2026-10-24，来源为 Loyalsoldier/v2ray-rules-dat，原记录的校验值与当前文件及 `geoip.dat.sha256sum` 一致。具体上游发布标签未记录。随包许可文本为 GPL 3，通知中含 MaxMind GeoLite2 归属。上游仓库说明生成流程使用 GeoLite2 Country CSV 及运营商 IP 数据。[Loyalsoldier v2ray-rules-dat 生成说明](https://github.com/Loyalsoldier/v2ray-rules-dat#规则文件生成方式)

```powershell
Get-ChildItem src-tauri/resources -File | Get-FileHash -Algorithm SHA256
```

## 服务图标

`public/icons/services/` 中的 Google、Claude、Gemini、Meta、Perplexity、Netflix、Bilibili、DAZN、Max、YouTube、TikTok、Steam、Spotify 和 Wikipedia 图标来自 `simple-icons@16.39.0`。Simple Icons 项目采用 CC0；具体品牌图标的商标和使用状态以其[免责声明](https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md)为准。其余服务图标是本项目制作的简化识别标记。

来源：[Simple Icons 16.39.0](https://www.npmjs.com/package/simple-icons/v/16.39.0)，[项目许可](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md)。
