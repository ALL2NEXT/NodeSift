import { execFileSync } from "node:child_process";
import { mkdirSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = process.argv[2] ?? join(root, "core-build");
mkdirSync(output, { recursive: true });
function build(source, name, entry, ...flags) {
  execFileSync("go", ["build", "-mod=readonly", "-trimpath", "-buildvcs=false",
    ...flags, "-o", join(output, name + ".exe"), entry], {
    cwd: join(root, "third_party", source), stdio: "inherit",
    env: { ...process.env, GOOS: "windows", GOARCH: "amd64", CGO_ENABLED: "0", GOWORK: "off" }
  });
}
build("xray-core", "xray", "./main", "-ldflags=-s -w");
build("sing-box", "sing-box", "./cmd/sing-box",
  "-tags=with_quic,with_dhcp,with_wireguard,with_utls,with_acme,with_clash_api,with_tailscale,with_cloudflared,with_naive_outbound,with_purego,with_usbip,with_openvpn,with_openconnect,with_ikev2,with_sstp,badlinkname,tfogo_checklinkname0",
  "-ldflags=-s -w -checklinkname=0 -X github.com/sagernet/sing-box/constant.Version=1.15.0-beta.4");
copyFileSync(join(root, "src-tauri/resources/libcronet.dll"), join(output, "libcronet.dll"));
