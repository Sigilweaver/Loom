//! Local model servers the bundled Server's AI proxy may reach.
//!
//! The Server's AI proxy refuses loopback and private addresses unless
//! `AI_ALLOWED_PRIVATE_UPSTREAMS` lists their origins. In the Full build the
//! user allows a model server (Ollama, LM Studio and the like) from Settings ->
//! AI; the list is kept in the settings store and passed to the bundled Server
//! when it starts. Only exact origins (`scheme://host:port`) of local
//! addresses are kept: never a wildcard, a range, a path, a public host, or a
//! link-local, multicast or unspecified address (see [`origin_of`]).

use std::net::{Ipv4Addr, Ipv6Addr};

use serde_json::Value;

/// Most origins kept. A user runs one or two model servers; the cap keeps a
/// damaged settings file from growing the Server's environment.
pub const MAX_LOCAL_MODEL_SERVERS: usize = 16;

/// The origin `scheme://host:port` of `input`, lower-cased and with the port
/// spelled out, or `None` unless it is a plain http(s) origin (no user info,
/// path, query or fragment) whose host is a local address ([`local_host`]).
pub fn origin_of(input: &str) -> Option<String> {
    let text = input.trim();
    let (scheme, rest) = text.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let default_port: u16 = match scheme.as_str() {
        "http" => 80,
        "https" => 443,
        _ => return None,
    };
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    if rest.is_empty() || rest.contains(['/', '?', '#', '@', '\\']) {
        return None;
    }

    let (host, port) = if let Some(bracketed) = rest.strip_prefix('[') {
        let (address, tail) = bracketed.split_once(']')?;
        let address: Ipv6Addr = address.parse().ok()?;
        if !is_local_ipv6(&address) {
            return None;
        }
        let port = match tail {
            "" => None,
            _ => Some(tail.strip_prefix(':')?),
        };
        (format!("[{address}]"), port)
    } else {
        let (name, port) = match rest.rsplit_once(':') {
            Some((name, port)) => (name, Some(port)),
            None => (rest, None),
        };
        (local_host(name)?, port)
    };

    let port = match port {
        None => default_port,
        Some(digits) => {
            if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            digits.parse::<u16>().ok().filter(|&p| p != 0)?
        }
    };
    Some(format!("{scheme}://{host}:{port}"))
}

/// `host` lower-cased when it names this computer or a local network, else
/// `None`. Accepted are:
///
/// - a dotted-quad IPv4 address, written canonically (no leading zeros), in
///   127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 or 100.64.0.0/10;
/// - `localhost` and `*.localhost`, a single-label name, and names under
///   `.local`, `.lan` and `.home.arpa`.
///
/// Every label must be letters, digits and inner hyphens. A label that is all
/// digits, or `0x` and hex digits, is refused outside a canonical dotted quad:
/// the system resolver reads such names (`0x7f.1`, `2851995305`, `127.1`) as
/// IPv4 addresses, which would get round the ranges above.
fn local_host(host: &str) -> Option<String> {
    let host = host.to_ascii_lowercase();
    if host.is_empty() || host.len() > 253 {
        return None;
    }
    let labels: Vec<&str> = host.split('.').collect();
    let all_numeric = |label: &&str| !label.is_empty() && label.bytes().all(|b| b.is_ascii_digit());
    if labels.len() == 4 && labels.iter().all(all_numeric) {
        let canonical = labels
            .iter()
            .all(|label| *label == "0" || (label.len() <= 3 && !label.starts_with('0')));
        let address: Ipv4Addr = host.parse().ok()?;
        return (canonical && is_local_ipv4(&address)).then(|| address.to_string());
    }
    let label_ok = |label: &&str| {
        !label.is_empty()
            && label.len() <= 63
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && !label.starts_with('-')
            && !label.ends_with('-')
            && !is_numeric_label(label)
    };
    if !labels.iter().all(label_ok) {
        return None;
    }
    let local = labels.len() == 1
        || matches!(labels.last(), Some(&("localhost" | "local" | "lan")))
        || (labels.len() > 2 && host.ends_with(".home.arpa"));
    local.then_some(host)
}

/// A label the resolver may read as a number: all digits, or `0x` and hex.
fn is_numeric_label(label: &str) -> bool {
    let hex = label
        .strip_prefix("0x")
        .is_some_and(|digits| digits.bytes().all(|b| b.is_ascii_hexdigit()));
    hex || label.bytes().all(|b| b.is_ascii_digit())
}

/// Loopback, private (RFC 1918) or shared (100.64.0.0/10, used by VPN meshes
/// such as Tailscale) IPv4.
fn is_local_ipv4(address: &Ipv4Addr) -> bool {
    let [a, b, ..] = address.octets();
    address.is_loopback() || address.is_private() || (a == 100 && (b & 0xc0) == 64)
}

/// `::1` or a unique local address (fc00::/7). Every other IPv6 address is
/// refused, IPv4-mapped and other forms that carry an IPv4 address included.
fn is_local_ipv6(address: &Ipv6Addr) -> bool {
    *address == Ipv6Addr::LOCALHOST || (address.segments()[0] & 0xfe00) == 0xfc00
}

/// Normalize the list the renderer sends: every entry must be an origin
/// ([`origin_of`]); duplicates are dropped and order is kept. The error names
/// the first entry that is not an origin.
pub fn normalize_list(origins: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for entry in origins {
        let origin =
            origin_of(entry).ok_or_else(|| format!("Not a model server address: {entry}"))?;
        if !out.contains(&origin) {
            out.push(origin);
        }
    }
    if out.len() > MAX_LOCAL_MODEL_SERVERS {
        return Err(format!(
            "At most {MAX_LOCAL_MODEL_SERVERS} local model servers can be allowed"
        ));
    }
    Ok(out)
}

/// The list as stored, read leniently: entries that are not origins are
/// skipped (a hand-edited or damaged file must not stop the Server), and the
/// list is cut at [`MAX_LOCAL_MODEL_SERVERS`].
pub fn list_from(stored: Option<&Value>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let Some(Value::Array(items)) = stored else {
        return out;
    };
    for origin in items.iter().filter_map(Value::as_str).filter_map(origin_of) {
        if out.len() == MAX_LOCAL_MODEL_SERVERS {
            break;
        }
        if !out.contains(&origin) {
            out.push(origin);
        }
    }
    out
}

/// The value of `AI_ALLOWED_PRIVATE_UPSTREAMS` for the bundled Server: a JSON
/// array of the allowed origins (`[]` when there are none).
pub fn env_value(origins: &[String]) -> String {
    serde_json::to_string(origins).unwrap_or_else(|_| "[]".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn origins_are_normalized() {
        let cases = [
            ("http://localhost:11434", "http://localhost:11434"),
            ("  HTTP://LocalHost:11434/ ", "http://localhost:11434"),
            ("http://127.0.0.1:1234", "http://127.0.0.1:1234"),
            ("http://gpu-box.local", "http://gpu-box.local:80"),
            ("https://192.168.1.20", "https://192.168.1.20:443"),
            ("http://[::1]:11434", "http://[::1]:11434"),
            ("http://[FD00::1]", "http://[fd00::1]:80"),
            ("http://[0:0:0:0:0:0:0:1]:8000", "http://[::1]:8000"),
        ];
        for (input, expected) in cases {
            assert_eq!(origin_of(input).as_deref(), Some(expected), "{input}");
        }
    }

    #[test]
    fn local_addresses_are_accepted() {
        for input in [
            "http://localhost:11434",
            "http://ollama.localhost:11434",
            "http://gpu-box:11434",
            "http://gpu-box.local:11434",
            "http://nas.lan:1234",
            "http://ai.home.arpa:8000",
            "http://127.0.0.1:11434",
            "http://127.1.2.3:11434",
            "http://10.0.0.5:8000",
            "http://172.16.0.1:8000",
            "http://172.31.255.255:8000",
            "http://192.168.1.20:1234",
            "http://100.64.0.1:11434",
            "http://100.127.255.255:11434",
            "http://[::1]:11434",
            "http://[fc00::1]:11434",
            "http://[fdab:cdef::1]:11434",
        ] {
            assert!(origin_of(input).is_some(), "{input}");
        }
    }

    #[test]
    fn non_local_addresses_are_refused() {
        for input in [
            // Link-local (cloud metadata), unspecified, multicast, broadcast.
            "http://169.254.169.254",
            "http://169.254.1.1:11434",
            "http://0.0.0.0:11434",
            "http://224.0.0.1:11434",
            "http://255.255.255.255:11434",
            "http://[::]:80",
            "http://[fe80::1]:11434",
            "http://[ff02::1]:11434",
            // IPv6 forms that carry an IPv4 address.
            "http://[::ffff:169.254.169.254]",
            "http://[::ffff:127.0.0.1]:11434",
            "http://[::127.0.0.1]:11434",
            "http://[64:ff9b::a9fe:a9fe]:80",
            "http://[2002:a9fe:a9fe::1]:80",
            // Numbers the resolver reads as IPv4 addresses.
            "http://0:11434",
            "http://0x7f.1:11434",
            "http://0x7f000001:11434",
            "http://2851995305",
            "http://2852039166",
            "http://127.1:11434",
            "http://127.0.1:11434",
            "http://0177.0.0.1:11434",
            "http://010.0.0.1:11434",
            "http://127.0.0.01:11434",
            "http://1.2.3.4.5:11434",
            "http://127.0.0.1.nip.io:11434",
            "http://box.0x10.local:11434",
            "http://0.0.0.0.local:80",
            // Public or other addresses and names.
            "http://evil.com:80",
            "http://8.8.8.8:11434",
            "http://100.128.0.1:11434",
            "http://172.32.0.1:11434",
            "http://[2001:db8::1]:11434",
            "http://[fc::1]:11434",
            "http://gpu.tailnet.ts.net:11434",
            "http://home.arpa:80",
            "http://localhost.evil.com:80",
            // Malformed names.
            "http://localhost.:11434",
            "http://a..local:11434",
            "http://-box.local:11434",
            "http://box-.local:11434",
            "http://[fe80::1%25eth0]:11434",
        ] {
            assert_eq!(origin_of(input), None, "{input}");
        }
    }

    #[test]
    fn anything_but_a_plain_origin_is_refused() {
        for input in [
            "",
            "localhost:11434",
            "ftp://localhost:21",
            "file:///etc/passwd",
            "http://",
            "http://localhost:11434/v1",
            "http://localhost:11434?x=1",
            "http://localhost:11434#x",
            "http://user@localhost:11434",
            "http://local host:11434",
            "http://*.local:11434",
            "http://localhost:",
            "http://localhost:0",
            "http://localhost:99999",
            "http://localhost:11a34",
            "http://[::1",
            "http://[]:80",
            "http://[::1]x",
            "http://.local",
            "http://a\"b:80",
        ] {
            assert_eq!(origin_of(input), None, "{input}");
        }
    }

    #[test]
    fn the_renderer_list_is_checked_and_deduplicated() {
        let list = vec![
            "http://localhost:11434".to_string(),
            "http://LOCALHOST:11434/".to_string(),
            "http://127.0.0.1:1234".to_string(),
        ];
        assert_eq!(
            normalize_list(&list).unwrap(),
            vec!["http://localhost:11434", "http://127.0.0.1:1234"]
        );
        let bad = vec!["http://localhost:11434/v1".to_string()];
        assert!(normalize_list(&bad)
            .unwrap_err()
            .contains("http://localhost:11434/v1"));
        let many: Vec<String> = (1..=MAX_LOCAL_MODEL_SERVERS + 1)
            .map(|port| format!("http://localhost:{port}"))
            .collect();
        assert!(normalize_list(&many).is_err());
    }

    #[test]
    fn the_stored_list_is_read_leniently() {
        assert!(list_from(None).is_empty());
        assert!(list_from(Some(&json!("http://localhost:11434"))).is_empty());
        let stored = json!([
            "http://localhost:11434",
            42,
            "not an origin",
            "http://localhost:11434",
            "http://10.0.0.5:8000"
        ]);
        assert_eq!(
            list_from(Some(&stored)),
            vec!["http://localhost:11434", "http://10.0.0.5:8000"]
        );
        let many: Vec<String> = (1..=40)
            .map(|port| format!("http://localhost:{port}"))
            .collect();
        assert_eq!(list_from(Some(&json!(many))).len(), MAX_LOCAL_MODEL_SERVERS);
    }

    #[test]
    fn env_value_is_a_json_array_of_origins() {
        assert_eq!(env_value(&[]), "[]");
        assert_eq!(
            env_value(&[
                "http://localhost:11434".to_string(),
                "http://[::1]:1234".to_string()
            ]),
            r#"["http://localhost:11434","http://[::1]:1234"]"#
        );
    }
}
