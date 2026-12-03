//! 仅开发构建可选择本地 npm 核心；下载器仍只管理 AppData，不能覆盖源码依赖。

use std::path::PathBuf;

pub fn local_dev_runtime_dir() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("JOYHOUSE_DEV_RUNTIME_DIR").filter(|p| !p.is_empty()) {
        return Some(PathBuf::from(path));
    }
    None
}

pub fn validate_local_dev_runtime(manifest: &super::ProductManifest) -> Result<(), String> {
    #[cfg(debug_assertions)]
    {
        let directory =
            local_dev_runtime_dir().ok_or("LOCAL_RUNTIME_MISSING: start with pnpm desktop:dev")?;
        return validate_directory(&directory, manifest);
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = manifest;
        Err("LOCAL_RUNTIME_DISABLED: local npm mode is only available in debug builds".into())
    }
}

#[cfg(debug_assertions)]
fn validate_directory(
    directory: &std::path::Path,
    manifest: &super::ProductManifest,
) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    use std::fs;
    fn json(path: &std::path::Path) -> Result<serde_json::Value, String> {
        let bytes =
            fs::read(path).map_err(|e| format!("LOCAL_RUNTIME_READ: {}: {e}", path.display()))?;
        serde_json::from_slice(&bytes).map_err(|e| format!("LOCAL_RUNTIME_JSON: {e}"))
    }
    let package = json(&directory.join("node_modules/@deepseek-ai/dsh/package.json"))?;
    let metadata = json(&directory.join("runtime.json"))?;
    let lock = fs::read(directory.join("package-lock.json"))
        .map_err(|e| format!("LOCAL_RUNTIME_LOCK: {e}"))?;
    let expected = include_bytes!("../../../../../runtime/package-lock.json");
    if !directory.is_absolute()
        || package["name"] != "@deepseek-ai/dsh"
        || package["version"].as_str() != Some(manifest.runtime.version.as_str())
        || metadata["source"]["commit"].as_str() != Some(manifest.source.commit.as_str())
        || Sha256::digest(&lock) != Sha256::digest(expected)
        || !directory.join(super::DSH_ENTRY_RELATIVE).is_file()
    {
        return Err("LOCAL_RUNTIME_MISMATCH: run pnpm runtime:prepare; local core must match the product version, source and lock".into());
    }
    Ok(())
}

#[cfg(all(test, debug_assertions))]
mod tests {
    use super::*;
    #[test]
    fn mismatched_or_missing_local_core_is_rejected() {
        let root =
            std::env::temp_dir().join(format!("joyhouse-local-runtime-{}", std::process::id()));
        std::fs::create_dir_all(root.join("node_modules/@deepseek-ai/dsh/lib")).unwrap();
        let manifest: crate::config::ProductManifest = serde_json::from_str(include_str!(
            "../../resources/joyhouse/product-manifest.json"
        ))
        .unwrap();
        assert!(validate_directory(&root, &manifest).is_err());
        std::fs::write(
            root.join("runtime.json"),
            serde_json::json!({"source":{"commit":manifest.source.commit}}).to_string(),
        )
        .unwrap();
        std::fs::write(
            root.join("package-lock.json"),
            include_bytes!("../../../../../runtime/package-lock.json"),
        )
        .unwrap();
        let package_path = root.join("node_modules/@deepseek-ai/dsh/package.json");
        std::fs::write(
            &package_path,
            serde_json::json!({"name":"@deepseek-ai/dsh","version":manifest.runtime.version})
                .to_string(),
        )
        .unwrap();
        std::fs::write(root.join(crate::config::DSH_ENTRY_RELATIVE), "").unwrap();
        assert!(validate_directory(&root, &manifest).is_ok());
        std::fs::write(
            &package_path,
            r#"{"name":"@deepseek-ai/dsh","version":"0.1.1"}"#,
        )
        .unwrap();
        assert!(validate_directory(&root, &manifest).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
