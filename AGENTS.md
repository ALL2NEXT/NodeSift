# NodeSift 工程约束

NodeSift 是独立 Git 仓库。源码、锁文件、测试和 Windows CI 放在本目录下。Tauri 2、Rust、TypeScript、Vite、原生 HTML/CSS 和 Web Worker 是现有技术栈。

- TypeScript 按 `app → modules → core → shared` 引用。`app/main.ts` 组装业务和 Worker。Worker 从业务 API 调用纯转换流水线。
- 跨业务引用使用目标模块的 `api.ts`。应用可通过 `composition.ts` 连接模块的界面和平台适配器。公开类型由拥有它的模块导出，或定义在 `shared/model`。
- `domain/` 保持纯逻辑。业务 UI 通过应用操作及注入的端口获取数据。存储、网络和平台实现置于数据适配器或 `core`，依赖从适配器指向稳定契约。
- `ProxyNode` 是转换、重命名和内核配置的中间模型。新增导入格式接入解析器注册表，新增编码规则接入同一流水线和兼容性诊断。
- `node` 持有节点集合和行 ID，`testing` 持有测试任务和结果，`location` 持有地区结果与缓存，`output` 持有筛选和列配置。跨模块写入经所有者的显式操作完成。
- 持久化设置归各业务，统一通过 `core/storage/preferences.ts` 读写。修改设置时验证已有键值、默认值和历史迁移。启动时先读取旧清洗阈值，再迁移节点测试设置。
- Tauri 调用通过 `core/ipc/transport.ts`。新命令同时更新 Rust 注册、TypeScript 契约、契约测试和接口文档。原生业务实现使用私有模块及受限可见性。
- Rust 测试探针通过 `testing/coordinator.rs` 调度，通过 `infrastructure/engine` 使用随包内核。更新生命周期逻辑时覆盖成功、启动错误和任务取消。
- 修改模板和样式时维护 `index.html` 的组装标记及 `app/styles.css` 的 CSS 层叠顺序。内核、许可证和打包资源的变更需要任务授权与可核对的来源。
- 提交前在 NodeSift 根目录运行下列检查。内核进程和原生应用构建使用 Windows 环境。

```powershell
npm ci
npm run typecheck
npm run architecture
npm run architecture:test
npm test
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

详细规则和自动化范围见[模块边界](docs/module-boundaries.md)及 [IPC 契约](docs/ipc-contracts.md)。
