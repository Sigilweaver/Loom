//! Whether a Tauri config bundles the server folder.
//!
//! Shared by `build.rs`, which reads the config the app is compiled with (the
//! `tauri.conf.json` file plus the CLI's `TAURI_CONFIG` overlay, as
//! `tauri-build` merges them) and records the answer for `lib.rs`, and by the
//! tests. The answer cannot be read at runtime: Tauri leaves
//! `bundle.resources` out of the config it embeds in the app.

use serde_json::Value;

/// The source path of the server folder in `bundle.resources`
/// (`tauri.conf.full.json`; scripts/build.py stages the folder there).
pub const SERVER_RESOURCE: &str = "binaries/loom-server";

/// Whether a `bundle.resources` value (a list of paths or a map of source to
/// target) includes the server folder.
pub fn resources_bundle_server(resources: &Value) -> bool {
    let is_server = |p: &str| p.trim_end_matches('/') == SERVER_RESOURCE;
    match resources {
        Value::Array(paths) => paths.iter().filter_map(Value::as_str).any(is_server),
        Value::Object(map) => map.keys().any(|p| is_server(p)),
        _ => false,
    }
}

/// The `bundle.resources` value that results from merging `overlay` (a JSON
/// merge patch, as the CLI's `TAURI_CONFIG`) into `base`. For this key a
/// merge patch keeps `base`'s value when `overlay` has none, replaces it when
/// either side is not an object, and merges two objects key by key.
pub fn merged_resources(base: &Value, overlay: Option<&Value>) -> Value {
    let base_res = base
        .pointer("/bundle/resources")
        .cloned()
        .unwrap_or(Value::Null);
    match overlay.and_then(|o| o.pointer("/bundle/resources")) {
        None => base_res,
        Some(Value::Object(over)) => {
            let mut merged = match base_res {
                Value::Object(map) => map,
                _ => serde_json::Map::new(),
            };
            for (k, v) in over {
                if v.is_null() {
                    merged.remove(k);
                } else {
                    merged.insert(k.clone(), v.clone());
                }
            }
            Value::Object(merged)
        }
        Some(other) => other.clone(),
    }
}
