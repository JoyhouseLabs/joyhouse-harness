//! JoyHouse 托管 profile 的安装与自愈。
//!
//! 该层只管理 JoyHouse 自有 profile 和内置 Workbench；官方 `web` profile 与
//! 用户创建的其它 profile 保持独立，不会被产品升级重写。

use crate::config;
use crate::service::{plugin, profile};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri::AppHandle;

static ENSURE_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn ensure_lock() -> &'static tokio::sync::Mutex<()> {
    ENSURE_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn package_dir(profile_dir: &Path, package: &str) -> Result<PathBuf, String> {
    let mut path = profile_dir.join("node_modules");
    let components: Vec<&str> = package.split('/').collect();
    if components.is_empty()
        || components.len() > 2
        || components
            .iter()
            .any(|part| part.is_empty() || *part == "." || *part == "..")
    {
        return Err("PRODUCT_PLUGIN_PACKAGE: invalid package name".to_string());
    }
    for component in components {
        path.push(component);
    }
    Ok(path)
}

fn profile_has_bundles(value: &Value, expected: &[String]) -> bool {
    let Some(actual) = value
        .pointer("/dsh/profile/bundles")
        .and_then(Value::as_array)
    else {
        return false;
    };
    let mut cursor = 0usize;
    for bundle in expected {
        let Some(offset) = actual[cursor..]
            .iter()
            .position(|candidate| candidate.as_str() == Some(bundle))
        else {
            return false;
        };
        cursor += offset + 1;
    }
    true
}

fn validate_installation(
    app_handle: &AppHandle,
    manifest: &config::ProductManifest,
) -> Result<(), String> {
    let profile_dir = profile::profile_dir_of(app_handle, &manifest.profile.id);
    let profile_path = profile_dir.join("package.json");
    let profile_value: Value = serde_json::from_str(
        &fs::read_to_string(&profile_path)
            .map_err(|e| format!("PRODUCT_PROFILE_READ: {}: {e}", profile_path.display()))?,
    )
    .map_err(|e| format!("PRODUCT_PROFILE_PARSE: {}: {e}", profile_path.display()))?;

    if !profile_has_bundles(&profile_value, &manifest.profile.bundles) {
        return Err("PRODUCT_PROFILE_BUNDLES: managed bundle order is incomplete".to_string());
    }
    for product_plugin in manifest.product_plugins() {
        if profile_value
            .pointer("/dependencies")
            .and_then(Value::as_object)
            .is_none_or(|dependencies| !dependencies.contains_key(&product_plugin.package))
        {
            return Err(
                "PRODUCT_PROFILE_DEPENDENCY: Product plugin dependency is missing".to_string(),
            );
        }

        let installed_dir = package_dir(&profile_dir, &product_plugin.package)?;
        let package_path = installed_dir.join("package.json");
        let installed: Value =
            serde_json::from_str(&fs::read_to_string(&package_path).map_err(|e| {
                format!(
                    "PRODUCT_PLUGIN_INSTALLED_READ: {}: {e}",
                    package_path.display()
                )
            })?)
            .map_err(|e| {
                format!(
                    "PRODUCT_PLUGIN_INSTALLED_PARSE: {}: {e}",
                    package_path.display()
                )
            })?;

        if installed.get("name").and_then(Value::as_str) != Some(product_plugin.package.as_str())
            || installed.get("version").and_then(Value::as_str)
                != Some(product_plugin.version.as_str())
            || installed
                .pointer("/dsh/bundle/patch")
                .and_then(Value::as_str)
                != Some("./cordis.patch.yml")
            || !installed_dir.join("cordis.patch.yml").is_file()
            || !installed_dir.join("lib/index.js").is_file()
            || !installed_dir.join("lib/client.js").is_file()
        {
            return Err(
                "PRODUCT_PLUGIN_INVALID: installed product plugin does not match the product pin"
                    .to_string(),
            );
        }
    }
    Ok(())
}

fn migrate_default_profile_once(app_handle: &AppHandle) {
    let mut setting = config::get_store_dat_setting(app_handle);
    if setting.product_profile_migrated {
        return;
    }
    setting.active_profile = config::MANAGED_PROFILE_ID.to_string();
    setting.product_profile_migrated = true;
    config::set_store_dat_setting(app_handle, setting);
}

/// 确保产品资源、托管 profile 与已安装 Workbench 三者完全匹配。
pub async fn ensure(app_handle: &AppHandle) -> Result<(), String> {
    let _guard = ensure_lock().lock().await;
    let manifest = config::product_manifest(app_handle)?;
    validate_installed_runtime(app_handle)?;
    let artifacts = manifest
        .product_plugins()
        .map(|plugin| config::stage_product_plugin(app_handle, plugin))
        .collect::<Result<Vec<_>, _>>()?;
    let scaffold_bundles: Vec<String> = manifest
        .profile
        .bundles
        .iter()
        .filter(|bundle| {
            !manifest
                .product_plugins()
                .any(|plugin| &plugin.package == *bundle)
        })
        .cloned()
        .collect();
    profile::ensure_managed_scaffold(app_handle, &scaffold_bundles)?;

    // 旧版插件安装日志解析器可能把 pnpm 的句末标点/边框误写成 allowBuilds 键
    // （如 `node-pty.`、`│`）。该文件属于 JoyHouse 托管档案，启动时最佳努力自愈；
    // 清理失败只告警，不能反过来阻断产品启动。
    match plugin::repair_managed_allow_builds(app_handle) {
        Ok(true) => log::info!("Repaired malformed allowBuilds entries in JoyHouse profile"),
        Ok(false) => {}
        Err(e) => log::warn!("JoyHouse allowBuilds repair skipped: {e}"),
    }

    if let Err(reason) = validate_installation(app_handle, &manifest) {
        log::info!("Repairing JoyHouse managed profile: {reason}");
        for artifact in &artifacts {
            plugin::install_product_plugin(app_handle, &manifest.profile.id, artifact).await?;
        }
        validate_installation(app_handle, &manifest)?;
    }

    migrate_default_profile_once(app_handle);
    Ok(())
}

/// 启动与安装共用实际文件判定，避免同版本的第三方运行包被误认为自有发行。
pub fn validate_installed_runtime(app_handle: &AppHandle) -> Result<(), String> {
    let manifest = config::product_manifest(app_handle)?;
    config::validate_runtime_version(&manifest, config::get_dsh_version(app_handle).as_deref())?;
    if config::local_dev_runtime_dir().is_some() {
        config::validate_local_dev_runtime(&manifest)
    } else {
        config::validate_runtime_receipt(&manifest, &config::get_dsh_install_path(app_handle))
    }
}

/// JoyHouse profile 启动前必须使用产品清单固定的 DSH 核心版本。
pub fn validate_runtime(app_handle: &AppHandle) -> Result<(), String> {
    if config::local_dev_runtime_dir().is_some() {
        return validate_installed_runtime(app_handle);
    }
    if profile::active_profile(app_handle) != config::MANAGED_PROFILE_ID {
        return Ok(());
    }
    let manifest = config::product_manifest(app_handle)?;
    config::validate_runtime_version(
        &manifest,
        crate::service::core::active_version(app_handle).as_deref(),
    )
}

/// 从随应用签名分发的产品清单构造精确运行时发行信息。
/// 下载 URL、release tag、commit 与平台摘要全部来自同一清单，不访问 `latest`。
pub fn runtime_release(
    app_handle: &AppHandle,
) -> Result<crate::service::download::LatestDshPkg, String> {
    let manifest = config::product_manifest(app_handle)?;
    let asset = config::product_runtime_asset(&manifest)?;
    let repository = manifest.runtime.release.repository.trim_end_matches('/');
    Ok(crate::service::download::LatestDshPkg {
        tag: manifest.runtime.release.tag.clone(),
        commit: manifest.runtime.release.commit.clone(),
        asset_url: format!(
            "{repository}/releases/download/{}/{}",
            manifest.runtime.release.tag, asset.name
        ),
        digest: Some(asset.digest),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn required_bundles_must_keep_product_order() {
        let expected = vec![
            "base".to_string(),
            "web".to_string(),
            "joyhouse".to_string(),
        ];
        let valid = serde_json::json!({
            "dsh": { "profile": { "bundles": ["base", "extra", "web", "joyhouse"] } }
        });
        let invalid = serde_json::json!({
            "dsh": { "profile": { "bundles": ["joyhouse", "base", "web"] } }
        });
        assert!(profile_has_bundles(&valid, &expected));
        assert!(!profile_has_bundles(&invalid, &expected));
    }

    #[test]
    fn package_path_rejects_traversal() {
        let root = Path::new("/profile");
        assert_eq!(
            package_dir(root, "@joyhouse/dsh-workbench").unwrap(),
            root.join("node_modules/@joyhouse/dsh-workbench")
        );
        assert!(package_dir(root, "../escape").is_err());
        assert!(package_dir(root, "a/b/c").is_err());
    }
}
