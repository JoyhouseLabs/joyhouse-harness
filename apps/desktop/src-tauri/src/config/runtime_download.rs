//! 运行包镜像只改变传输位置，发行版本和摘要始终由产品清单决定。

fn configured_base() -> Result<Option<reqwest::Url>, String> {
    let value = std::env::var("JOYHOUSE_RUNTIME_DOWNLOAD_BASE_URL")
        .ok()
        .or_else(|| option_env!("JOYHOUSE_RUNTIME_DOWNLOAD_BASE_URL").map(str::to_owned));
    value
        .filter(|s| !s.trim().is_empty())
        .map(|s| parse_base(&s))
        .transpose()
}

fn parse_base(value: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(value.trim())
        .map_err(|_| "RUNTIME_DOWNLOAD_CONFIG: expected an HTTPS base URL".to_string())?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("RUNTIME_DOWNLOAD_CONFIG: use an HTTPS directory URL without credentials, query or fragment".into());
    }
    url.set_path(&format!("{}/", url.path().trim_end_matches('/')));
    Ok(url)
}

fn sources(base: Option<&reqwest::Url>, official: &str) -> Result<Vec<String>, String> {
    let url = reqwest::Url::parse(official).map_err(|e| format!("RUNTIME_DOWNLOAD_URL: {e}"))?;
    let path = url
        .path()
        .strip_prefix("/JoyhouseLabs/joyhouse-harness-runtime/releases/download/")
        .filter(|p| {
            p.split('/').count() == 2
                && !p.split('/').any(|s| s.is_empty() || s == "." || s == "..")
        })
        .ok_or("RUNTIME_DOWNLOAD_URL: expected a pinned Joyhouse release asset")?;
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("RUNTIME_DOWNLOAD_URL: expected a pinned Joyhouse release asset".into());
    }
    let mut urls = Vec::new();
    if let Some(base) = base {
        urls.push(format!("{}{path}", base.as_str()));
    }
    urls.push(official.to_owned());
    urls.push(super::mirror_download_url(official));
    Ok(urls)
}

pub fn runtime_download_sources(official: &str) -> Result<Vec<String>, String> {
    sources(configured_base()?.as_ref(), official)
}

fn within_base(base: &reqwest::Url, url: &reqwest::Url) -> bool {
    url.origin() == base.origin()
        && url.path().starts_with(base.path())
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}

pub fn is_configured_runtime_download(url: &reqwest::Url) -> bool {
    configured_base()
        .ok()
        .flatten()
        .is_some_and(|base| within_base(&base, url))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn oss_precedes_github_and_preserves_tag_and_filename() {
        let base = parse_base("https://assets.example.com/harness").unwrap();
        let official = "https://github.com/JoyhouseLabs/joyhouse-harness-runtime/releases/download/dsh-0.2.2-rc.1-123/deepseek-harness-pkg-macos-arm64.zip";
        let list = sources(Some(&base), official).unwrap();
        assert_eq!(list[0], "https://assets.example.com/harness/dsh-0.2.2-rc.1-123/deepseek-harness-pkg-macos-arm64.zip");
        assert_eq!(list[1], official);
        assert_eq!(sources(None, official).unwrap().len(), 2);
        assert!(sources(
            Some(&base),
            "https://github.com/other/repo/releases/download/a/b.zip"
        )
        .is_err());
    }
    #[test]
    fn mirror_scope_rejects_credentials_insecure_urls_and_other_paths() {
        for bad in [
            "http://example.com",
            "https://user:pass@example.com",
            "https://example.com?a=b",
            "https://example.com/#x",
        ] {
            assert!(parse_base(bad).is_err());
        }
        let base = parse_base("https://assets.example.com/harness").unwrap();
        assert!(within_base(&base, &base.join("tag/core.zip").unwrap()));
        for bad in [
            "https://assets.example.com/harness-other/core.zip",
            "https://assets.example.com/else/core.zip",
            "https://evil.example/harness/core.zip",
            "http://assets.example.com/harness/core.zip",
        ] {
            assert!(!within_base(&base, &reqwest::Url::parse(bad).unwrap()));
        }
    }
}
