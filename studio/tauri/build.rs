#[path = "src/bundle_config.rs"]
mod bundle_config;

/// Record whether the config this app is compiled with bundles the server
/// folder, as `LOOM_CONFIG_BUNDLES_SERVER` (`1` or `0`). `lib.rs` compares it
/// with the `bundled-server` feature at startup.
fn record_bundled_server_config() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-env-changed=TAURI_CONFIG");
    let base: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string("tauri.conf.json").expect("read tauri.conf.json"),
    )
    .expect("tauri.conf.json is valid JSON");
    let overlay: Option<serde_json::Value> = std::env::var("TAURI_CONFIG")
        .ok()
        .map(|s| serde_json::from_str(&s).expect("TAURI_CONFIG is valid JSON"));
    let resources = bundle_config::merged_resources(&base, overlay.as_ref());
    let bundles = bundle_config::resources_bundle_server(&resources);
    println!(
        "cargo:rustc-env=LOOM_CONFIG_BUNDLES_SERVER={}",
        if bundles { "1" } else { "0" }
    );
}

fn main() {
    record_bundled_server_config();
    tauri_build::build()
}
