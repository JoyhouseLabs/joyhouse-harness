//! 每库独立同步配置。凭据和基线留在宿主私有目录，不进入资料库、iframe 或模型。
pub mod engine;
mod remote;
#[cfg(test)]
mod tests;
use super::files;
use engine::{Remote, State};
use remote::{Connection, HttpRemote};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::OnceLock,
};
use tauri::{AppHandle, Manager};

pub fn gate() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}
#[derive(Serialize, Deserialize)]
struct Config {
    connection: Connection,
    enabled: bool,
    #[serde(default)]
    last_success: Option<u64>,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    configured: bool,
    enabled: bool,
    endpoint: Option<String>,
    account: Option<String>,
    vault: Option<String>,
    last_success: Option<u64>,
}
fn directory(app: &AppHandle, root: &Path) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|_| "SYNC_STORAGE_FAILED: app directory")?;
    let dir = data
        .join(if cfg!(debug_assertions) {
            "vault-sync.dev"
        } else {
            "vault-sync"
        })
        .join(engine::hash(root.to_string_lossy().as_bytes()));
    fs::create_dir_all(&dir).map_err(|_| "SYNC_STORAGE_FAILED: create directory")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))
            .map_err(|_| "SYNC_STORAGE_FAILED: permissions")?;
    }
    Ok(dir)
}
fn read_config(dir: &Path) -> Result<Option<Config>, String> {
    match fs::read(dir.join("connection.json")) {
        Ok(data) => serde_json::from_slice(&data)
            .map(Some)
            .map_err(|_| "SYNC_CONFIG_INVALID: corrupt connection".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("SYNC_STORAGE_FAILED: read connection".into()),
    }
}
fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec(value).map_err(|_| "SYNC_STORAGE_FAILED: encode")?;
    files::atomic_write(path, &bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|_| "SYNC_STORAGE_FAILED: permissions")?;
    }
    Ok(())
}
pub fn status(app: &AppHandle) -> Result<Status, String> {
    let Ok(root) = files::vault_root(app) else {
        return Ok(Status::default());
    };
    let config = read_config(&directory(app, &root)?)?;
    Ok(config
        .map(|c| Status {
            configured: true,
            enabled: c.enabled,
            endpoint: Some(c.connection.endpoint),
            account: Some(c.connection.account),
            vault: Some(c.connection.vault),
            last_success: c.last_success,
        })
        .unwrap_or_default())
}
pub async fn connect(app: &AppHandle) -> Result<Status, String> {
    let root = files::vault_root(app)?;
    // 系统选择器不会把连接文件内容发送给嵌入页面。
    let picked = rfd::AsyncFileDialog::new()
        .add_filter("JSON", &["json"])
        .pick_file()
        .await;
    let Some(picked) = picked else {
        return status(app);
    };
    let meta = fs::metadata(picked.path()).map_err(|_| "SYNC_CONFIG_INVALID: connection file")?;
    if meta.len() > 16384 {
        return Err("SYNC_CONFIG_INVALID: connection file too large".into());
    }
    let connection: Connection = serde_json::from_slice(
        &fs::read(picked.path()).map_err(|_| "SYNC_CONFIG_INVALID: connection file")?,
    )
    .map_err(|_| "SYNC_CONFIG_INVALID: connection file")?;
    remote::validate(&connection)?;
    let dir = directory(app, &root)?;
    if let Some(existing) = read_config(&dir)? {
        if existing.connection.endpoint != connection.endpoint
            || existing.connection.vault != connection.vault
            || existing.connection.account != connection.account
        {
            return Err("SYNC_DIFFERENT_VAULT: disconnect before changing cloud library".into());
        }
    }
    HttpRemote::new(connection.clone())?.manifest().await?;
    write_json(
        &dir.join("connection.json"),
        &Config {
            connection,
            enabled: true,
            last_success: None,
        },
    )?;
    status(app)
}
pub fn configure(app: &AppHandle, mode: &str) -> Result<Status, String> {
    let dir = directory(app, &files::vault_root(app)?)?;
    let Some(mut config) = read_config(&dir)? else {
        return status(app);
    };
    if mode == "disconnect" {
        // 先删除基线再删连接：故障时最多产生保守冲突，不能错误沿用其他云库基线。
        if dir.join("state.json").exists() {
            fs::remove_file(dir.join("state.json"))
                .map_err(|_| "SYNC_STORAGE_FAILED: remove state")?;
        }
        fs::remove_file(dir.join("connection.json"))
            .map_err(|_| "SYNC_STORAGE_FAILED: remove connection")?;
    } else {
        config.enabled = match mode {
            "enable" => true,
            "pause" => false,
            _ => return Err("SYNC_CONFIG_INVALID: mode".into()),
        };
        write_json(&dir.join("connection.json"), &config)?;
    }
    status(app)
}
pub async fn run(app: &AppHandle) -> Result<engine::Report, String> {
    let root = files::vault_root(app)?;
    let dir = directory(app, &root)?;
    let mut config = read_config(&dir)?.ok_or("SYNC_NOT_CONFIGURED: connect a cloud library")?;
    if !config.enabled {
        return Err("SYNC_PAUSED: local-only mode".into());
    }
    let state_path = dir.join("state.json");
    let mut state: State = match fs::read(&state_path) {
        Ok(data) => serde_json::from_slice(&data)
            .map_err(|_| "SYNC_STATE_INVALID: baseline unreadable; reconnect to recover")?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => State::default(),
        Err(_) => return Err("SYNC_STORAGE_FAILED: baseline unreadable".into()),
    };
    let remote = HttpRemote::new(config.connection.clone())?;
    let report = tokio::time::timeout(
        std::time::Duration::from_secs(120),
        engine::synchronize(&root, &mut state, &remote, &|state| {
            write_json(&state_path, state)
        }),
    )
    .await
    .map_err(|_| "SYNC_TIMEOUT: progress retained; retry")??;
    config.last_success = Some(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
    );
    write_json(&dir.join("connection.json"), &config)?;
    Ok(report)
}
pub async fn history(app: &AppHandle, path: &str, before: &str) -> Result<Value, String> {
    if !path.is_empty() {
        engine::validate_path(path)?;
    }
    if !before.is_empty() && before.parse::<u64>().is_err() {
        return Err("SYNC_INVALID_REVISION: cursor".into());
    }
    let dir = directory(app, &files::vault_root(app)?)?;
    let config = read_config(&dir)?.ok_or("SYNC_NOT_CONFIGURED: history unavailable")?;
    let mut params = vec![("path", path.into())];
    if !before.is_empty() {
        params.push(("before", before.into()));
    }
    HttpRemote::new(config.connection)?
        .request("history", &params, None)
        .await
}
pub async fn restore(app: &AppHandle, path: &str, revision: &str) -> Result<String, String> {
    engine::validate_path(path)?;
    let rev = revision
        .parse::<u64>()
        .map_err(|_| "SYNC_INVALID_REVISION: revision")?;
    let root = files::vault_root(app)?;
    let dir = directory(app, &root)?;
    let config = read_config(&dir)?.ok_or("SYNC_NOT_CONFIGURED: history unavailable")?;
    let bytes = HttpRemote::new(config.connection)?
        .version(path, rev)
        .await?
        .ok_or("SYNC_DELETED_VERSION: select a non-deleted version")?;
    // 恢复为副本，既可找回已删内容，也不会覆盖当前未同步的新版本。
    engine::preserve(&root, path, "restored", &bytes)
}
