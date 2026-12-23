import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { apiTypeViolations, classify, dependencyViolation, platformReferences } from "./rules.mjs";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const posix = (value) => value.replaceAll("\\", "/");
const retiredPaths = [
  "src/ui", "src/styles.css",
  "src-tauri/src/node_test.rs", "src-tauri/src/region_lookup.rs",
];

function importReference(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    if (!node.moduleSpecifier) return;
    return { value: node.moduleSpecifier, kind: node.isTypeOnly || node.importClause?.isTypeOnly ? "type" : "static" };
  }
  if (ts.isExternalModuleReference(node)) return { value: node.expression, kind: "static" };
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    return { value: node.argument.literal, kind: "type" };
  }
  if (ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
    return { value: node.arguments[0], kind: "dynamic" };
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Worker") {
    const [url] = node.arguments ?? [];
    if (url && ts.isNewExpression(url) && ts.isIdentifier(url.expression) && url.expression.text === "URL" &&
        url.arguments?.[1]?.getText() === "import.meta.url") {
      return { value: url.arguments[0], kind: "worker" };
    }
    return { kind: "worker" };
  }
  if (ts.isCallExpression(node) && /^import\.meta\.glob(?:Eager)?$/.test(node.expression.getText())) {
    return { kind: "dynamic" };
  }
}

function cycles(vertices, edges, rule) {
  const outgoing = new Map(vertices.map((file) => [file, new Set()]));
  for (const { from, to } of edges) outgoing.get(from)?.add(to);
  const active = new Set();
  const done = new Set();
  const violations = [];
  function visit(file) {
    if (done.has(file)) return;
    active.add(file);
    for (const next of outgoing.get(file) ?? []) {
      if (active.has(next)) {
        const chain = [...active].slice([...active].indexOf(next));
        violations.push({ from: file, to: next, rule, reason: [...chain, next].join(" -> ") });
      } else {
        visit(next);
      }
    }
    active.delete(file);
    done.add(file);
  }
  for (const file of vertices) visit(file);
  return violations;
}

export function inspectArchitecture(root = projectRoot) {
  const src = path.join(root, "src");
  const configFile = path.join(root, "tsconfig.json");
  const config = ts.readConfigFile(configFile, ts.sys.readFile);
  if (config.error) throw Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const program = ts.createProgram(options.fileNames, options.options);
  const checker = program.getTypeChecker();
  const files = new Map(program.getSourceFiles()
    .filter((source) => !source.isDeclarationFile && path.relative(src, source.fileName).split(path.sep)[0] !== "..")
    .map((source) => [posix(path.relative(src, source.fileName)), source]));
  const moduleResolution = ts.createModuleResolutionCache(root, (name) =>
    ts.sys.useCaseSensitiveFileNames ? name : name.toLowerCase(), options.options);
  const edges = [];
  const violations = retiredPaths.filter(file => existsSync(path.join(root, file))).map(from => ({
    from, rule: "legacy-path", reason: "This path was replaced by a business module or the app composition.",
  }));
  for (const [from, source] of files) {
    if (classify(from).layer === "legacy") {
      violations.push({ from, rule: "legacy-path", reason: "Source file is outside the current layer directories." });
    }
    violations.push(...platformReferences(source, checker, from));
    function visit(node) {
      const reference = importReference(node);
      if (reference) {
        const { value, kind } = reference;
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        if (!value || !ts.isStringLiteralLike(value)) {
          violations.push({
            from, to: value?.getText(source), line, rule: "dynamic-dependency",
            reason: "Use a string literal or a statically declared worker URL.",
          });
        } else {
          const specifier = value.text;
          const resolution = ts.resolveModuleName(specifier, source.fileName,
            options.options, ts.sys, moduleResolution).resolvedModule;
          const name = resolution && posix(path.relative(src, resolution.resolvedFileName));
          const to = files.has(name) ? name : null;
          const edge = { from, to, line, specifier, kind };
          edges.push(edge);
          const internal = specifier.startsWith(".") || specifier.startsWith("/") ||
            Object.keys(options.options.paths ?? {}).some((alias) =>
              alias.includes("*") ? specifier.startsWith(alias.split("*")[0]) : specifier === alias);
          if ((internal || kind === "worker") && !to) {
            violations.push({
              from, to: specifier, line, rule: "unresolved-internal",
              reason: "Import could not be resolved to a TypeScript app source.",
            });
          }
          const violation = dependencyViolation(edge);
          if (violation) violations.push({ from, to: to ?? specifier, line, rule: violation[0], reason: violation[1] });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  const internal = edges.filter((edge) => edge.to);
  const moduleNames = Object.fromEntries([...files.keys()].map((file) => [file, classify(file).module]));
  const moduleNodes = [...new Set(Object.values(moduleNames))].sort();
  const moduleEdges = [...new Map(internal.map(({ from, to }) => ({
    from: moduleNames[from], to: moduleNames[to],
  })).filter(({ from, to }) => from !== to).map((edge) => [JSON.stringify(edge), edge])).values()];
  violations.push(...cycles([...files.keys()], internal, "file-cycle"));
  violations.push(...cycles(moduleNodes, moduleEdges, "module-cycle"));
  violations.push(...apiTypeViolations(program, files));
  return {
    files: { nodes: [...files.keys()].sort(), edges: internal },
    modules: { nodes: moduleNodes, edges: moduleEdges },
    violations,
  };
}

function graphOutput(graph, format) {
  if (format === "json") return JSON.stringify(graph, null, 2);
  if (format !== "dot") throw Error(`Unknown graph format: ${format}`);
  const pairs = [...new Set(graph.edges.map(({ from, to }) =>
    `  ${JSON.stringify(from)} -> ${JSON.stringify(to)};`))];
  return ["digraph G {", "  rankdir=LR;", ...graph.nodes.map((id) =>
    `  ${JSON.stringify(id)};`), ...pairs, "}"].join("\n");
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [, , ...args] = process.argv;
  const { files, modules, violations } = inspectArchitecture();
  const graphMode = args.indexOf("--graph");
  if (graphMode !== -1) {
    const mode = args[graphMode + 1];
    if (!["files", "modules"].includes(mode)) throw Error("Use --graph files or --graph modules.");
    console.log(graphOutput(mode === "files" ? files : modules,
      args.includes("--json") ? "json" : "dot"));
  }
  for (const { from, to, line, rule, reason } of violations) {
    console.error(`[NodeSift/${rule}] ${from}${line ? `:${line}` : ""}${to ? ` -> ${to}` : ""} | ${reason}`);
  }
  if (violations.length) process.exitCode = 1;
  else if (graphMode === -1) console.log(`Architecture OK | ${files.nodes.length} files, ${modules.nodes.length} groups, ${files.edges.length} internal imports`);
}
