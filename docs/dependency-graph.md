# 依赖图

箭头从引用方指向依赖方。当前图以 `b1c4712` 的代码为准，TypeScript 统计包含类型导入和静态 Worker URL。Rust 图展示主要业务依赖，由源码核对。

## TypeScript

应用和十个业务模块的引用如下。所有业务模块直接使用 `shared`。除 conversion 外的业务模块还使用 `core`，`core` 依赖 `shared`。应用也直接使用共享 DOM 工具。这些公共边为图表可读性列在文字中。

```mermaid
flowchart LR
    app["app"] --> worker["workers"]
    app --> conversion["conversion"]
    app --> subscription["subscription"]
    app --> node["node"]
    app --> rename["rename"]
    app --> testing["testing"]
    app --> location["location"]
    app --> ingest["import"]
    app --> exporter["export"]
    app --> output["output"]
    app --> settings["settings"]
    worker --> conversion
    ingest --> conversion
    conversion --> node
    conversion --> subscription
    node --> testing
    rename --> node
    rename --> testing
    rename --> location
    location --> node
    location --> testing
    exporter --> node
    output --> node
    output --> testing
    output --> location
```

订阅响应的 Worker 探测和重命名后的 URI 编码由 `app/main.ts` 注入。两条运行时调用通过参数建立，静态模块没有反向引用。

## Rust 桌面端

```mermaid
flowchart LR
    bin["main.rs"] --> lib["lib.rs"]
    lib --> app["app"]
    app --> subscription["subscription"]
    app --> testing["testing"]
    app --> location["location"]
    app --> files["file"]
    app --> capture["capture"]
    testing --> engine["infrastructure/engine"]
    testing --> network["infrastructure/network"]
    location --> network
    subscription --> network
    subscription --> error["shared/command_error"]
    files --> error
    capture --> error
```

## 跨语言边界

```mermaid
flowchart LR
    worker["conversion.worker.ts"] --> conv["conversion API"]
    conv --> wasm["#submorph / WASM"]
    wasm --> lib["third_party/submorph"]
    testing["testing/composition.ts"] --> ipc["core/ipc/transport.ts"]
    ipc -->|run_node_test_group| coordinator["Rust testing/coordinator.rs"]
    coordinator -->|代理探针| engine["CoreProcess"]
    engine --> binary["Mihomo"]
```

这里展示运行时调用链。Submorph 通过包导入映射加载，Mihomo 由 Cargo 构建脚本编译并嵌入桌面程序。它们均不计入 TypeScript 内部引用数字。构建来源见[第三方资源](third-party-resources.md)。

## 导出完整图

```powershell
npm run --silent architecture -- --graph files
npm run --silent architecture -- --graph modules
npm run --silent architecture -- --graph files --json
npm run --silent architecture -- --graph modules --json
```

默认输出 Graphviz DOT。JSON 中的文件边带有原始导入路径、行号和引用类型。在 `b1c4712` 上，检查器报告 150 个文件、14 个组、470 条内部引用，模块图包含 46 条组间引用。文件和业务组均无环。切换版本后以 `npm run architecture` 和导出的图为准。

## 历史基线

以下为重构前的 `c75752a0a042d9801df7c02cee3828517a3bcca2`，当时统计到 46 个 TypeScript 文件、167 条内部引用。图中 core 与 Worker 之间的双向箭头来自目录聚合，基线文件级检查未发现环。

```mermaid
flowchart LR
    main["src/main.ts"] --> ui["src/ui"]
    main --> tests["src/node-test.ts"]
    main --> core["src/core"]
    ui --> tests
    ui --> core
    tests --> core
    core -->|Worker URL| worker["src/workers"]
    worker -->|流水线| core
    bin["Rust main.rs"] --> lib["Rust lib.rs"]
    lib --> node_test["node_test.rs"]
    lib --> lookup["region_lookup.rs"]
```
