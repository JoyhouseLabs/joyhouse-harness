//! 知识库 vault Tauri 命令。
//!
//! 与 gateway 桥一致：命令是 `service::vault` 的薄包装，不携带额外逻辑。
//! 文件操作经 `spawn_blocking` 执行，避免目录树/索引扫描阻塞异步运行时。
//! 除 `vault_pick_folder` 外，命令只接受 vault 相对路径（`/` 分隔），路径
//! 校验在 service 层完成（组件白名单 + canonicalize 前缀守卫）。

use tauri::AppHandle;

use crate::service::vault;

async fn run_blocking<T, F>(app_handle: AppHandle, op: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
{
    let _guard = vault::sync::gate().lock().await;
    tauri::async_runtime::spawn_blocking(move || op(&app_handle))
        .await
        .map_err(|e| format!("VAULT_TASK_FAILED: {e}"))?
}

#[tauri::command]
pub async fn vault_status(app_handle: AppHandle) -> Result<vault::VaultStatus, String> {
    run_blocking(app_handle, vault::status).await
}

/// 系统目录选择器（rfd）。取消返回 `None`。
#[tauri::command]
pub async fn vault_pick_folder() -> Result<Option<String>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .set_title("选择知识库文件夹")
        .pick_folder()
        .await;
    Ok(picked.map(|p| p.path().to_string_lossy().to_string()))
}

/// 设置 vault 根目录。`path = None` 使用默认位置；目录为空时建立初始结构。
#[tauri::command]
pub async fn vault_set_root(
    app_handle: AppHandle,
    path: Option<String>,
) -> Result<vault::VaultStatus, String> {
    run_blocking(app_handle, move |app| vault::set_root(app, path.clone())).await
}

#[tauri::command]
pub async fn vault_list(app_handle: AppHandle) -> Result<Vec<vault::VaultEntry>, String> {
    run_blocking(app_handle, vault::list).await
}

#[tauri::command]
pub async fn vault_read(
    app_handle: AppHandle,
    path: String,
) -> Result<vault::VaultFile, String> {
    run_blocking(app_handle, move |app| vault::read(app, &path)).await
}

#[tauri::command]
pub async fn vault_write(
    app_handle: AppHandle,
    path: String,
    content: String,
    expected_content: Option<String>,
) -> Result<(), String> {
    run_blocking(app_handle, move |app| vault::write_guarded(app, &path, &content, expected_content.as_deref())).await
}

#[tauri::command]
pub async fn vault_create(
    app_handle: AppHandle,
    dir: String,
    name: String,
) -> Result<String, String> {
    run_blocking(app_handle, move |app| vault::create(app, &dir, &name)).await
}

#[tauri::command]
pub async fn vault_rename(
    app_handle: AppHandle,
    path: String,
    new_name: String,
) -> Result<String, String> {
    run_blocking(app_handle, move |app| vault::rename(app, &path, &new_name)).await
}

#[tauri::command]
pub async fn vault_delete(app_handle: AppHandle, path: String) -> Result<(), String> {
    run_blocking(app_handle, move |app| vault::delete(app, &path)).await
}

#[tauri::command]
pub async fn vault_index(app_handle: AppHandle) -> Result<vault::index::VaultIndex, String> {
    run_blocking(app_handle, move |app| vault::build_index(app)).await
}

#[tauri::command]
pub async fn vault_search(
    app_handle: AppHandle,
    query: String,
) -> Result<Vec<vault::search::VaultSearchHit>, String> {
    run_blocking(app_handle, move |app| vault::search(app, &query)).await
}

/// 附件读取（data URL）：自定义协议被 iframe 环境阻止时的回退通道。
#[tauri::command]
pub async fn vault_read_asset(
    app_handle: AppHandle,
    path: String,
) -> Result<vault::VaultAsset, String> {
    run_blocking(app_handle, move |app| vault::read_asset(app, &path)).await
}

/// 附件写入（base64 输入，仅图片白名单）。
#[tauri::command]
pub async fn vault_write_asset(
    app_handle: AppHandle,
    path: String,
    data_base64: String,
) -> Result<(), String> {
    run_blocking(app_handle, move |app| {
        vault::write_asset(app, &path, &data_base64)
    })
    .await
}

#[tauri::command]
pub async fn vault_sync_status(app_handle: AppHandle) -> Result<vault::sync::Status, String> {
    run_blocking(app_handle, vault::sync::status).await
}
#[tauri::command]
pub async fn vault_sync_connect(app_handle: AppHandle) -> Result<vault::sync::Status, String> {
    let _guard = vault::sync::gate().lock().await;
    vault::sync::connect(&app_handle).await
}
#[tauri::command]
pub async fn vault_sync_configure(app_handle: AppHandle, mode: String) -> Result<vault::sync::Status, String> {
    run_blocking(app_handle, move |app| vault::sync::configure(app, &mode)).await
}
#[tauri::command]
pub async fn vault_sync_run(app_handle: AppHandle) -> Result<vault::sync::engine::Report, String> {
    let _guard = vault::sync::gate().lock().await;
    vault::sync::run(&app_handle).await
}
#[tauri::command]
pub async fn vault_sync_history(app_handle: AppHandle, path: String, before: String) -> Result<serde_json::Value, String> {
    let _guard = vault::sync::gate().lock().await;
    vault::sync::history(&app_handle, &path, &before).await
}
#[tauri::command]
pub async fn vault_sync_restore(app_handle: AppHandle, path: String, revision: String) -> Result<String, String> {
    let _guard = vault::sync::gate().lock().await;
    vault::sync::restore(&app_handle, &path, &revision).await
}
