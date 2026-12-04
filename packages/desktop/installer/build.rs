use std::path::PathBuf;

/// 安装包把桌面版本体（exe + resources）压成一份 payload.bin 直接编进 exe。
/// payload 由 scripts/build-installer.mjs 生成；单独 `cargo build` 时没有 payload，
/// 就塞一份空的进去，界面照样能开（安装按钮会报「安装包不完整」），方便调界面。
fn main() {
    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let payload = std::env::var("GANDI3_SETUP_PAYLOAD")
        .map(PathBuf::from)
        .unwrap_or_else(|_| manifest_dir.join("payload").join("payload.bin"));
    println!("cargo:rerun-if-env-changed=GANDI3_SETUP_PAYLOAD");
    println!("cargo:rerun-if-changed={}", payload.display());

    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("payload.bin");
    if payload.is_file() {
        std::fs::copy(&payload, &out).expect("copy payload");
    } else {
        println!("cargo:warning=no installer payload at {}, embedding an empty one", payload.display());
        std::fs::write(&out, b"").expect("write empty payload");
    }

    tauri_build::build()
}
