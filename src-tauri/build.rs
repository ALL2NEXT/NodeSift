fn main() {
    for path in [
        "../third_party/sing-box",
        "../third_party/xray-core",
        "../scripts/build-engines.mjs",
        "resources/libcronet.dll",
    ] {
        println!("cargo:rerun-if-changed={path}");
    }
    let status = std::process::Command::new("node")
        .arg("../scripts/build-engines.mjs")
        .arg(std::env::var_os("OUT_DIR").unwrap())
        .status()
        .expect("cannot run Node.js");
    assert!(status.success(), "Go engine build failed");
    tauri_build::build()
}
