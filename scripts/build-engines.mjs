import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = process.argv[2] ?? join(root, "core-build");
mkdirSync(output, { recursive: true });

const mihomoDir = join(root, "third_party", "mihomo");

function git(args) {
  try {
    const safeDirectory = mihomoDir.replaceAll("\\", "/");
    return execFileSync("git", ["-c", `safe.directory=${safeDirectory}`, ...args], {
      cwd: mihomoDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function mihomoVersion() {
  if (process.env.MIHOMO_VERSION) return process.env.MIHOMO_VERSION;
  const branch = git(["branch", "--show-current"]);
  if (branch === "Alpha" || branch === "Beta") {
    return `${branch.toLowerCase()}-${git(["rev-parse", "--short", "HEAD"]) || "local"}`;
  }
  return git(["describe", "--tags", "--always", "--dirty"]) || "local";
}

const version = mihomoVersion();
const buildTime = process.env.MIHOMO_BUILDTIME || git(["show", "-s", "--format=%cI", "HEAD"]) || new Date().toISOString();
const ldflags = [
  "-s", "-w", "-buildid=",
  `-X github.com/metacubex/mihomo/constant.Version=${version}`,
  `-X github.com/metacubex/mihomo/constant.BuildTime=${buildTime}`,
].join(" ");

execFileSync("go", [
  "build", "-mod=readonly", "-trimpath", "-buildvcs=false",
  "-tags=with_gvisor", `-ldflags=${ldflags}`,
  "-o", join(output, "mihomo.exe"), ".",
], {
  cwd: mihomoDir,
  stdio: "inherit",
  env: {
    ...process.env,
    GOOS: "windows",
    GOARCH: "amd64",
    GOAMD64: process.env.GOAMD64 || "v1",
    CGO_ENABLED: "0",
    GOWORK: "off",
  },
});
