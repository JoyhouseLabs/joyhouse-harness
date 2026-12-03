//! JoyHouse 产品清单与随安装包分发的 Workbench 资源。
//!
//! 产品清单把上游源码、可兼容的 DSH 运行时和 JoyHouse 插件版本分开记录。
//! 运行时只接受安装包内的清单与 tarball，不在用户机器上解析 npm `latest`。

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Manager};

use super::get_base_dir;

pub const MANAGED_PROFILE_ID: &str = "joyhouse";
pub const COMPATIBILITY_PROFILE_ID: &str = "web";

const PRODUCT_RESOURCE_DIR: &str = "joyhouse";
const PRODUCT_MANIFEST_FILE: &str = "product-manifest.json";

const ALLOWED_PRODUCT_PLUGINS: &[&str] = &[
    "@joyhouse/dsh-workbench",
    "@joyhouse/dsh-knowledge",
    "@joyhouse/dsh-creator",
    "@joyhouse/dsh-workos",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductManifest {
    pub schema_version: u32,
    pub profile: ProductProfile,
    pub source: ProductSource,
    pub runtime: ProductRuntime,
    pub plugin: ProductPlugin,
    #[serde(default)]
    pub plugins: Vec<ProductPlugin>,
    pub gateway: ProductGateway,
}

impl ProductManifest {
    /// 主工作台与独立扩展统一参与安装、摘要和版本校验。
    pub fn product_plugins(&self) -> impl Iterator<Item = &ProductPlugin> {
        std::iter::once(&self.plugin).chain(self.plugins.iter())
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductGateway {
    pub contract_version: u32,
    pub provider: String,
    pub display_name: String,
    pub credential_ref: String,
    pub protocol: String,
    pub gateway_base_url: Option<String>,
    pub control_plane_url: Option<String>,
    pub models: Vec<ProductGatewayModel>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductGatewayModel {
    pub id: String,
    pub name: String,
    pub context_window: u64,
    pub max_tokens: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductProfile {
    pub id: String,
    pub name: String,
    pub package: String,
    pub bundles: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductSource {
    pub repository: String,
    pub commit: String,
    pub version: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductRuntime {
    pub package: String,
    pub version: String,
    pub release: ProductRuntimeRelease,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductRuntimeRelease {
    pub repository: String,
    pub tag: String,
    pub commit: String,
    pub assets: HashMap<String, String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductPlugin {
    pub package: String,
    pub version: String,
    pub artifact: String,
    pub sha256: String,
}

fn product_dir_in(root: &Path) -> Option<PathBuf> {
    let flat = root.join(PRODUCT_RESOURCE_DIR);
    if flat.join(PRODUCT_MANIFEST_FILE).is_file() {
        return Some(flat);
    }
    let nested = root.join("resources").join(PRODUCT_RESOURCE_DIR);
    nested
        .join(PRODUCT_MANIFEST_FILE)
        .is_file()
        .then_some(nested)
}

fn source_product_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join(PRODUCT_RESOURCE_DIR)
}

fn product_dir(app_handle: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(resource_root) = app_handle.path().resource_dir() {
        if let Some(path) = product_dir_in(&resource_root) {
            return Ok(path);
        }
    }
    let source = source_product_dir();
    source
        .join(PRODUCT_MANIFEST_FILE)
        .is_file()
        .then_some(source)
        .ok_or_else(|| "PRODUCT_RESOURCES_MISSING: JoyHouse product manifest not found".to_string())
}

fn is_safe_artifact_name(name: &str) -> bool {
    let mut components = Path::new(name).components();
    matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none()
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn validate_manifest(manifest: &ProductManifest) -> Result<(), String> {
    if !matches!(manifest.schema_version, 2 | 3) {
        return Err(format!(
            "PRODUCT_MANIFEST_SCHEMA: unsupported schema {}",
            manifest.schema_version
        ));
    }
    if manifest.profile.id != MANAGED_PROFILE_ID
        || manifest.profile.name.trim().is_empty()
        || manifest.profile.package != format!("dsh-profile-{MANAGED_PROFILE_ID}")
    {
        return Err("PRODUCT_MANIFEST_PROFILE: invalid managed profile identity".to_string());
    }
    if manifest.source.repository.trim().is_empty()
        || manifest.source.commit.len() != 40
        || !manifest
            .source
            .commit
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
        || manifest.source.version != manifest.runtime.version
    {
        return Err("PRODUCT_MANIFEST_SOURCE: invalid or incompatible source pin".to_string());
    }
    if manifest.runtime.package != "@deepseek-ai/dsh" || manifest.runtime.version.trim().is_empty()
    {
        return Err("PRODUCT_MANIFEST_RUNTIME: invalid DSH runtime pin".to_string());
    }
    let release_version = manifest
        .runtime
        .release
        .tag
        .strip_prefix("dsh-")
        .and_then(|value| value.rsplit_once('-').map(|pair| pair.0));
    if manifest.runtime.release.repository != "https://github.com/JoyhouseLabs/joyhouse-harness-runtime"
        || release_version != Some(manifest.runtime.version.as_str())
        || manifest.runtime.release.commit.len() != 40
        || !manifest
            .runtime
            .release
            .commit
            .bytes()
            .all(|b| b.is_ascii_hexdigit())
        || manifest.runtime.release.assets.values().any(|digest| {
            digest.len() != 71
                || !digest.starts_with("sha256:")
                || !digest[7..].bytes().all(|b| b.is_ascii_hexdigit())
        })
    {
        return Err("PRODUCT_MANIFEST_RELEASE: invalid runtime release pin".to_string());
    }
    if manifest.plugin.package != "@joyhouse/dsh-workbench" {
        return Err("PRODUCT_MANIFEST_PLUGIN: invalid primary plugin".to_string());
    }
    let mut packages = std::collections::HashSet::new();
    let mut artifacts = std::collections::HashSet::new();
    for plugin in manifest.product_plugins() {
        if !ALLOWED_PRODUCT_PLUGINS.contains(&plugin.package.as_str())
            || !packages.insert(&plugin.package)
            || !artifacts.insert(&plugin.artifact)
            || plugin.version.trim().is_empty()
            || !is_safe_artifact_name(&plugin.artifact)
            || plugin.sha256.len() != 64
            || !plugin.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || !manifest.profile.bundles.contains(&plugin.package)
        {
            return Err(format!(
                "PRODUCT_MANIFEST_PLUGIN: invalid JoyHouse plugin pin: {}",
                plugin.package
            ));
        }
    }
    if manifest.gateway.contract_version != 1
        || manifest.gateway.provider != "joyhouse"
        || manifest.gateway.display_name.trim().is_empty()
        || manifest.gateway.credential_ref != "JOYHOUSE_GATEWAY_TOKEN"
        || manifest.gateway.protocol != "openai-completions"
        || manifest.gateway.models.is_empty()
        || manifest.gateway.models.iter().any(|model| {
            model.id.trim().is_empty()
                || model.name.trim().is_empty()
                || model.context_window == 0
                || model.max_tokens == 0
        })
    {
        return Err("PRODUCT_MANIFEST_GATEWAY: invalid JoyHouse gateway contract".to_string());
    }
    let mut model_ids = std::collections::HashSet::new();
    if manifest
        .gateway
        .models
        .iter()
        .any(|model| !model_ids.insert(model.id.as_str()))
    {
        return Err("PRODUCT_MANIFEST_GATEWAY: duplicate gateway model id".to_string());
    }
    validate_optional_product_url(
        manifest.gateway.gateway_base_url.as_deref(),
        "gatewayBaseUrl",
    )?;
    validate_optional_product_url(
        manifest.gateway.control_plane_url.as_deref(),
        "controlPlaneUrl",
    )?;
    Ok(())
}

fn validate_optional_product_url(value: Option<&str>, field: &str) -> Result<(), String> {
    let Some(value) = value else {
        return Ok(());
    };
    let url = reqwest::Url::parse(value)
        .map_err(|_| format!("PRODUCT_MANIFEST_GATEWAY: {field} is not an absolute URL"))?;
    let loopback_http = url.scheme() == "http"
        && url.host_str().is_some_and(|host| {
            host == "127.0.0.1" || host == "localhost" || host == "[::1]" || host == "::1"
        });
    if url.scheme() != "https" && !loopback_http {
        return Err(format!(
            "PRODUCT_MANIFEST_GATEWAY: {field} must use HTTPS or loopback HTTP"
        ));
    }
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(format!(
            "PRODUCT_MANIFEST_GATEWAY: {field} contains unsupported URL components"
        ));
    }
    Ok(())
}

fn environment_url(name: &str, fallback: &Option<String>) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| fallback.clone())
}

/// 解析产品清单与运行时环境覆盖后的 JoyHouse 网关配置。
pub fn resolved_product_gateway(app_handle: &AppHandle) -> Result<ProductGateway, String> {
    let mut gateway = product_manifest(app_handle)?.gateway;
    gateway.gateway_base_url =
        environment_url("JOYHOUSE_GATEWAY_BASE_URL", &gateway.gateway_base_url);
    gateway.control_plane_url =
        environment_url("JOYHOUSE_CONTROL_PLANE_URL", &gateway.control_plane_url);
    validate_optional_product_url(gateway.gateway_base_url.as_deref(), "gatewayBaseUrl")?;
    validate_optional_product_url(gateway.control_plane_url.as_deref(), "controlPlaneUrl")?;
    Ok(gateway)
}

#[derive(Debug, Clone)]
pub struct ProductRuntimeAsset {
    pub name: String,
    pub digest: String,
}

pub fn product_runtime_asset(manifest: &ProductManifest) -> Result<ProductRuntimeAsset, String> {
    let name = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => "deepseek-harness-pkg-windows.zip",
        ("macos", "aarch64") => "deepseek-harness-pkg-macos-arm64.zip",
        ("macos", "x86_64") => "deepseek-harness-pkg-macos-x64.zip",
        ("linux", "x86_64") => "deepseek-harness-pkg-linux.zip",
        (os, arch) => {
            return Err(format!(
                "PRODUCT_RUNTIME_PLATFORM: unsupported platform {os} {arch}"
            ))
        }
    };
    let digest = manifest
        .runtime
        .release
        .assets
        .get(name)
        .cloned()
        .ok_or_else(|| format!("PRODUCT_RUNTIME_ASSET: no digest for {name}"))?;
    Ok(ProductRuntimeAsset {
        name: name.to_string(),
        digest,
    })
}

fn load_manifest_from_dir(dir: &Path) -> Result<ProductManifest, String> {
    let path = dir.join(PRODUCT_MANIFEST_FILE);
    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("PRODUCT_MANIFEST_READ: {}: {e}", path.display()))?;
    let manifest: ProductManifest = serde_json::from_str(&raw)
        .map_err(|e| format!("PRODUCT_MANIFEST_PARSE: {}: {e}", path.display()))?;
    validate_manifest(&manifest)?;
    Ok(manifest)
}

pub fn product_manifest(app_handle: &AppHandle) -> Result<ProductManifest, String> {
    load_manifest_from_dir(&product_dir(app_handle)?)
}

/// 校验安装包资源并把 tarball 暂存到稳定的应用数据目录。
///
/// profile 的 `file:` 依赖会持久化该路径，因此不能直接引用可能随应用升级改变的
/// `.app`/安装目录。相同摘要的文件保持不动，摘要不符时才精确替换该版本资源。
pub fn stage_product_plugin(
    app_handle: &AppHandle,
    plugin: &ProductPlugin,
) -> Result<PathBuf, String> {
    let resource_dir = product_dir(app_handle)?;
    let source = resource_dir.join(&plugin.artifact);
    let bytes =
        fs::read(&source).map_err(|e| format!("PRODUCT_PLUGIN_READ: {}: {e}", source.display()))?;
    let actual = sha256(&bytes);
    if actual != plugin.sha256 {
        return Err(format!(
            "PRODUCT_PLUGIN_INTEGRITY: expected {}, got {actual}",
            plugin.sha256
        ));
    }

    let destination_dir = get_base_dir(app_handle)
        .join("dependencies")
        .join("joyhouse");
    fs::create_dir_all(&destination_dir).map_err(|e| format!("PRODUCT_PLUGIN_MKDIR: {e}"))?;
    let destination = destination_dir.join(&plugin.artifact);
    if fs::read(&destination)
        .ok()
        .is_some_and(|existing| sha256(&existing) == plugin.sha256)
    {
        return Ok(destination);
    }

    let temporary =
        destination_dir.join(format!(".{}.{}.tmp", plugin.artifact, std::process::id()));
    fs::write(&temporary, bytes).map_err(|e| format!("PRODUCT_PLUGIN_STAGE: {e}"))?;
    if destination.exists() {
        fs::remove_file(&destination).map_err(|e| format!("PRODUCT_PLUGIN_REPLACE: {e}"))?;
    }
    fs::rename(&temporary, &destination).map_err(|e| format!("PRODUCT_PLUGIN_COMMIT: {e}"))?;
    Ok(destination)
}

pub fn validate_runtime_version(
    manifest: &ProductManifest,
    installed: Option<&str>,
) -> Result<(), String> {
    match installed {
        Some(version) if version == manifest.runtime.version => Ok(()),
        Some(version) => Err(format!(
            "PRODUCT_RUNTIME_MISMATCH: JoyHouse requires {}, installed {version}",
            manifest.runtime.version
        )),
        None => Err("PRODUCT_RUNTIME_UNKNOWN: installed DSH version is unavailable".to_string()),
    }
}

/// 同版本也可能来自不同打包方；以已校验压缩包内的构建记录识别实际安装来源。
pub fn validate_runtime_receipt(
    manifest: &ProductManifest,
    directory: &Path,
) -> Result<(), String> {
    let receipt: serde_json::Value = fs::read(directory.join("joyhouse-runtime-build.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or_else(|| {
            "PRODUCT_RUNTIME_BUILD_MISMATCH: Joyhouse runtime build receipt is missing".to_string()
        })?;
    let target = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "darwin-arm64",
        ("macos", "x86_64") => "darwin-x64",
        ("windows", "x86_64") => "win32-x64",
        ("linux", "x86_64") => "linux-x64",
        _ => return Err("PRODUCT_RUNTIME_PLATFORM: unsupported platform".to_string()),
    };
    if receipt["schemaVersion"].as_u64() != Some(1)
        || receipt["version"].as_str() != Some(manifest.runtime.version.as_str())
        || receipt["commit"].as_str() != Some(manifest.runtime.release.commit.as_str())
        || receipt["sourceCommit"].as_str() != Some(manifest.source.commit.as_str())
        || receipt["target"].as_str() != Some(target)
        || receipt["smoke"].as_str() != Some("passed")
    {
        return Err(
            "PRODUCT_RUNTIME_BUILD_MISMATCH: installed build differs from the Joyhouse product pin"
                .to_string(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_product_manifest_and_digest_match() {
        let dir = source_product_dir();
        let manifest = load_manifest_from_dir(&dir).expect("valid product manifest");
        for plugin in manifest.product_plugins() {
            let artifact = fs::read(dir.join(&plugin.artifact)).expect("product tarball");
            assert_eq!(sha256(&artifact), plugin.sha256);
        }
        assert_eq!(manifest.profile.id, MANAGED_PROFILE_ID);
        assert_eq!(manifest.runtime.version, "0.2.2-rc.2");
        assert_eq!(manifest.schema_version, 3);
        assert_eq!(manifest.gateway.provider, "joyhouse");
        assert_eq!(manifest.gateway.credential_ref, "JOYHOUSE_GATEWAY_TOKEN");
    }

    #[test]
    fn extension_pins_reject_duplicates_and_unsafe_artifacts() {
        let manifest = load_manifest_from_dir(&source_product_dir()).unwrap();
        let expected = if super::super::ENTERPRISE { vec!["@joyhouse/dsh-workos"] } else { vec!["@joyhouse/dsh-knowledge", "@joyhouse/dsh-creator"] };
        assert_eq!(manifest.plugins.iter().map(|p| p.package.as_str()).collect::<Vec<_>>(), expected);
        let mut duplicate = manifest.clone();
        duplicate.plugins.push(duplicate.plugins[0].clone());
        assert!(validate_manifest(&duplicate).is_err());
        let mut unsafe_path = manifest.clone();
        unsafe_path.plugins[0].artifact = "../escape.tgz".to_string();
        assert!(validate_manifest(&unsafe_path).is_err());
        let mut missing_bundle = manifest.clone();
        missing_bundle
            .profile
            .bundles
            .retain(|name| name != &manifest.plugins[0].package);
        assert!(validate_manifest(&missing_bundle).is_err());
        let mut unknown_plugin = manifest.clone();
        unknown_plugin.plugins[0].package = "@joyhouse/unreviewed".to_string();
        unknown_plugin.profile.bundles.push("@joyhouse/unreviewed".to_string());
        assert!(validate_manifest(&unknown_plugin).is_err());
    }

    #[test]
    fn runtime_version_must_match_exactly() {
        let manifest = load_manifest_from_dir(&source_product_dir()).unwrap();
        assert!(validate_runtime_version(&manifest, Some("0.2.2-rc.2")).is_ok());
        assert!(validate_runtime_version(&manifest, Some("0.2.2-rc.1")).is_err());
        assert!(validate_runtime_version(&manifest, Some("0.1.1-rc.2")).is_err());
        assert!(validate_runtime_version(&manifest, None).is_err());
    }

    #[test]
    fn runtime_release_accepts_joyhouse_and_rejects_other_repositories() {
        let mut manifest = load_manifest_from_dir(&source_product_dir()).unwrap();
        manifest.runtime.release.repository =
            "https://github.com/JoyhouseLabs/joyhouse-harness-runtime".to_string();
        assert!(validate_manifest(&manifest).is_ok());
        manifest.runtime.release.repository = "https://github.com/unknown/runtime".to_string();
        assert!(validate_manifest(&manifest).is_err());
    }

    #[test]
    fn same_version_requires_the_pinned_runtime_build() {
        let mut manifest = load_manifest_from_dir(&source_product_dir()).unwrap();
        manifest.runtime.release.repository =
            "https://github.com/JoyhouseLabs/joyhouse-harness-runtime".to_string();
        let directory = std::env::temp_dir().join(format!(
            "joyhouse-runtime-receipt-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&directory).unwrap();
        assert!(validate_runtime_receipt(&manifest, &directory).is_err());
        let target = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("macos", "aarch64") => "darwin-arm64",
            ("macos", "x86_64") => "darwin-x64",
            ("windows", "x86_64") => "win32-x64",
            ("linux", "x86_64") => "linux-x64",
            _ => return,
        };
        let receipt = serde_json::json!({"schemaVersion": 1, "version": manifest.runtime.version,
            "commit": manifest.runtime.release.commit, "sourceCommit": manifest.source.commit,
            "target": target, "smoke": "passed"});
        let path = directory.join("joyhouse-runtime-build.json");
        fs::write(&path, serde_json::to_vec(&receipt).unwrap()).unwrap();
        assert!(validate_runtime_receipt(&manifest, &directory).is_ok());
        for (key, value) in [
            ("commit", "old-packager"),
            ("target", "wrong-arch"),
            ("smoke", "skipped"),
        ] {
            let mut changed = receipt.clone();
            changed[key] = value.into();
            fs::write(&path, serde_json::to_vec(&changed).unwrap()).unwrap();
            assert!(validate_runtime_receipt(&manifest, &directory).is_err());
        }
        fs::remove_dir_all(&directory).unwrap();
    }

    #[test]
    fn artifact_name_rejects_path_traversal() {
        assert!(is_safe_artifact_name("workbench.tgz"));
        assert!(!is_safe_artifact_name("../workbench.tgz"));
        assert!(!is_safe_artifact_name("nested/workbench.tgz"));
        assert!(!is_safe_artifact_name("/tmp/workbench.tgz"));
    }
}
