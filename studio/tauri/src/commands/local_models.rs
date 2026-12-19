//! Local model servers the bundled Server's AI proxy may reach.
//!
//! The Server's AI proxy refuses loopback and private addresses unless
//! `AI_ALLOWED_PRIVATE_UPSTREAMS` lists their origins. In the Full build the
//! user allows a model server (Ollama, LM Studio and the like) from Settings ->
//! AI; the list is kept in the settings store and passed to the bundled Server
//! when it starts. Only exact origins (`scheme://host:port`) are kept: never a
//! wildcard, a range or a path.

use serde_json::Value;

/// Most origins kept. A user runs one or two model servers; the cap keeps a
/// damaged settings file from growing the Server's environment.
pub const MAX_LOCAL_MODEL_SERVERS: usize = 16;

/// The origin `scheme://host:port` of `input`, lower-cased and with the port
/// spelled out, or `None` unless it is a plain http(s) origin: no user info,
/// path, query or fragment, and a host made only of letters, digits, dots and
/// hyphens (or a bracketed IPv6 address).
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
        let ok = !address.is_empty()
            && address
                .chars()
                .all(|c| c.is_ascii_hexdigit() || c == ':' || c == '.');
        if !ok {
            return None;
        }
        let port = match tail {
            "" => None,
            _ => Some(tail.strip_prefix(':')?),
        };
        (format!("[{}]", address.to_ascii_lowercase()), port)
    } else {
        let (name, port) = match rest.rsplit_once(':') {
            Some((name, port)) => (name, Some(port)),
            None => (rest, None),
        };
        let ok = !name.is_empty()
            && !name.starts_with(['.', '-'])
            && name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
        if !ok {
            return None;
        }
        (name.to_ascii_lowercase(), port)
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
        ];
        for (input, expected) in cases {
            assert_eq!(origin_of(input).as_deref(), Some(expected), "{input}");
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
