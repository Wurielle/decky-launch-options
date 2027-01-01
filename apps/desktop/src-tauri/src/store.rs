//! Anonymous Store downloads only. Both desktop and preview use this boundary.
use reqwest::{
    Client, Url,
    dns::{Addrs, Name, Resolve, Resolving},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{net::IpAddr, sync::OnceLock, time::Duration};

const MAX_BYTES: usize = 2 * 1024 * 1024;
const INVALID: &str = "Enter a public HTTP or HTTPS URL to a Store JSON file.";
const TOO_LARGE: &str = "Store download exceeds 2 MiB.";

#[derive(Serialize)]
pub struct Response {
    status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<Value>,
}

#[derive(Debug, PartialEq)]
enum Resource {
    Metadata,
    Catalog,
    PresetList,
    Preset,
}

fn scope(id: &str) -> bool {
    id.eq_ignore_ascii_case("%2A") || id.parse::<u32>().is_ok()
}

fn validate(input: &str) -> Result<(Url, Resource), String> {
    if input.len() > 4096 || input.contains(['\\', '\r', '\n', '\t']) {
        return Err(INVALID.into());
    }
    let url = Url::parse(input).map_err(|_| INVALID)?;
    // Domain names must pass through PublicDns. Literal addresses could
    // otherwise bypass the resolver in the HTTP connector.
    let host = url.domain().ok_or(INVALID)?;
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
        || !host.contains('.')
        || host
            .split('.')
            .any(|s| s.is_empty() || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        || [".local", ".localhost", ".internal", ".home.arpa"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
    {
        return Err(INVALID.into());
    }
    let parts: Vec<_> = url.path().split('/').skip(1).collect();
    let resource = match (url.scheme(), host, parts.as_slice()) {
        ("https", "api.github.com", ["repos", _, _, "contents", "presets", "steam", id])
            if scope(id)
                && url
                    .query()
                    .is_some_and(|q| q.starts_with("ref=") && q.len() > 4 && !q.contains('&')) =>
        {
            Resource::PresetList
        }
        ("https", "raw.githubusercontent.com", [_, _, "refs", "heads", _, "recipes.json"])
            if url.query().is_none_or(|q| {
                q.strip_prefix("_=")
                    .is_some_and(|v| v.parse::<u64>().is_ok())
            }) =>
        {
            Resource::Catalog
        }
        (
            "https",
            "raw.githubusercontent.com",
            [_, _, "refs", "heads", _, "presets", "steam", id, file],
        ) if scope(id) && file.ends_with(".json") && url.query().is_none() => Resource::Preset,
        // Contents requests must match the narrow preset listing above.
        (_, "api.github.com", ["repos", _, _, "contents", ..]) => return Err(INVALID.into()),
        // A custom host can only return a store definition, never an arbitrary
        // response body. Recipes and presets are always resolved on GitHub.
        _ => Resource::Metadata,
    };
    Ok((url, resource))
}

// Exclude local, shared, documentation, reserved and transition ranges.
// In particular, do not accept IPv4-mapped or translated IPv6 addresses.
fn public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            !v.is_private()
                && !v.is_link_local()
                && !v.is_documentation()
                && !matches!(
                    v.octets(),
                    [0 | 127 | 224..=255, ..]
                        | [100, 64..=127, ..]
                        | [192, 0, 0, _]
                        | [192, 88, 99, _]
                        | [198, 18 | 19, ..]
                        | [168, 63, 129, 16]
                )
        }
        IpAddr::V6(v) => {
            (0x2000..=0x3fff).contains(&v.segments()[0])
                && !matches!(
                    v.segments(),
                    [0x2001, 0..=0x1ff | 0xdb8, ..] | [0x2002 | 0x3fff, ..]
                )
        }
    }
}

struct PublicDns;

impl Resolve for PublicDns {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            // Validate the actual candidates used by the connector. Never
            // preflight a hostname and then resolve it a second time.
            let absolute = format!("{}.", name.as_str());
            let addresses = tokio::net::lookup_host((absolute, 0)).await?;
            Ok(Box::new(addresses.filter(|addr| public(addr.ip()))) as Addrs)
        })
    }
}

#[derive(Deserialize, Serialize)]
struct Metadata {
    name: String,
    description: String,
    #[serde(rename = "type")]
    kind: String,
    github: Repository,
}

#[derive(Deserialize, Serialize)]
struct Repository {
    repository: String,
    branch: String,
}

fn decode(resource: Resource, bytes: &[u8]) -> Option<Value> {
    match resource {
        Resource::Metadata => serde_json::from_slice::<Metadata>(bytes)
            .ok()
            .map(|store| json!(store)),
        _ => serde_json::from_slice(bytes).ok(),
    }
}

fn download_error(err: reqwest::Error) -> String {
    if err.is_timeout() {
        "Store download timed out. Please try again.".into()
    } else {
        "Could not download Store data. Check the URL and network connection.".into()
    }
}

pub async fn read(input: &str) -> Result<Response, String> {
    let (url, resource) = validate(input)?;
    static CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();
    let client = CLIENT
        .get_or_init(|| {
            Client::builder()
                .user_agent("Launch-Options-Store")
                .no_proxy()
                .dns_resolver(PublicDns)
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .timeout(Duration::from_secs(15))
                .build()
                .map_err(download_error)
        })
        .as_ref()
        .map_err(Clone::clone)?;
    let response = client.get(url).send().await.map_err(download_error)?;
    collect(resource, response).await
}

async fn collect(resource: Resource, mut response: reqwest::Response) -> Result<Response, String> {
    let status = response.status().as_u16();
    if !response.status().is_success() {
        return Ok(Response { status, body: None });
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_BYTES as u64)
    {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(download_error)? {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return Err(TOO_LARGE.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Response {
        status,
        body: decode(resource, &bytes),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_the_reference_resources_and_custom_store_definitions() {
        for (url, expected) in [
            ("http://example.test/other.json", Resource::Metadata),
            (
                "https://example.test/manifest?branch=main",
                Resource::Metadata,
            ),
            (
                "https://raw.githubusercontent.com/user/repo/refs/heads/dev/store.json",
                Resource::Metadata,
            ),
            (
                "https://raw.githubusercontent.com/user/repo/refs/heads/test%2Fbranch/recipes.json?_=123",
                Resource::Catalog,
            ),
            (
                "https://api.github.com/repos/user/repo/contents/presets/steam/%2A?ref=test%2Fbranch",
                Resource::PresetList,
            ),
            (
                "https://raw.githubusercontent.com/user/repo/refs/heads/dev/presets/steam/123/file%20name.json",
                Resource::Preset,
            ),
        ] {
            let (request, resource) = validate(url).unwrap();
            assert_eq!(request.as_str(), url);
            assert_eq!(resource, expected);
        }
    }

    #[test]
    fn only_public_json_sources_can_be_requested() {
        for url in [
            "file:///store.json",
            "ftp://example.test/store.json",
            "https://user:pass@example.test/store.json",
            "http://localhost/store.json",
            "https://printer.local/store.json",
            "http://[::1]/store.json",
            "http://127.1/store.json",
            "http://example.test:8080/store.json",
            "https://api.github.com/repos/u/r/contents?ref=dev",
            "https://api.github.com/repos/u/r/contents/presets/steam/123?ref=dev&other=x",
        ] {
            assert!(validate(url).is_err(), "{url}");
        }
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "100.64.1.1",
            "192.168.1.2",
            "172.16.0.1",
            "169.254.169.254",
            "0.0.0.0",
            "224.0.0.1",
            "::",
            "::1",
            "fe80::1",
            "fc00::1",
            "::ffff:127.0.0.1",
            "64:ff9b::1",
            "2002:7f00:1::1",
            "2001:db8::1",
        ] {
            assert!(!public(ip.parse().unwrap()), "{ip}");
        }
        assert!(public("1.1.1.1".parse().unwrap()));
        assert!(public("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn metadata_exposes_only_the_store_fields() {
        let data = br#"{"name":"Sample","description":"","type":"github","ignored":true,
            "github":{"repository":"u/r","branch":"dev","ignored":1}}"#;
        let item = decode(Resource::Metadata, data).unwrap();
        assert_eq!(item["github"]["repository"], "u/r");
        assert!(item.get("ignored").is_none());
        assert!(item["github"].get("ignored").is_none());
        assert!(decode(Resource::Metadata, b"[]").is_none());
        let (_, kind) = validate("https://example.test/manifest").unwrap();
        assert_eq!(decode(kind, data), Some(item));
        for invalid in [
            b"not JSON".as_slice(),
            b"{}",
            br#"{"name":"missing fields"}"#,
        ] {
            assert!(decode(Resource::Metadata, invalid).is_none());
        }
    }

    #[test]
    fn bounds_bodies_and_returns_only_status_on_http_errors() {
        let response = |code, bytes: Vec<u8>| {
            let res = tauri::http::Response::builder()
                .status(code)
                .body(bytes)
                .unwrap();
            tauri::async_runtime::block_on(collect(Resource::Catalog, res.into()))
        };
        let res = response(200, b"[]".to_vec()).unwrap();
        assert_eq!(res.body, Some(json!([])));
        assert!(response(200, vec![0; MAX_BYTES + 1]).is_err());
        assert!(response(200, b"bad".to_vec()).unwrap().body.is_none());
        for status in [302, 404, 429] {
            let res = response(status, b"[]".to_vec()).unwrap();
            assert_eq!(res.status, status);
            assert!(res.body.is_none());
        }
    }
}
