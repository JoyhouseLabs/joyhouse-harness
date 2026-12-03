//! JoyHouse 网关 Tauri 命令：仅返回公开状态。

use crate::service::gateway;
use tauri::AppHandle;

#[tauri::command]
pub async fn get_joyhouse_gateway_status(
    app_handle: AppHandle,
) -> Result<gateway::GatewayStatus, String> {
    gateway::status(&app_handle).await
}

#[tauri::command]
pub async fn start_joyhouse_checkout(
    app_handle: AppHandle,
) -> Result<gateway::GatewayStatus, String> {
    gateway::start_checkout(&app_handle).await
}

#[tauri::command]
pub async fn sync_joyhouse_gateway(
    app_handle: AppHandle,
) -> Result<gateway::GatewayStatus, String> {
    gateway::sync(&app_handle).await
}
