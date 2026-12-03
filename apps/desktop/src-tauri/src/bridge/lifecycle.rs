//! 依赖安装、自愈与 Harness 服务生命周期管理。
//!
//! 覆盖三块：依赖（Node.js / 打包 Harness / pnpm）的安装与「记录滞后」自愈、
//! Harness 服务进程的启停与状态查询，以及运行时三件套的就绪判断。

use std::sync::OnceLock;

use crate::config;
use crate::service::cli;
use crate::service::download::{self, Installable};
use crate::service::product;
use crate::service::workflow;
use tauri::AppHandle;

/// 并发安装互斥：状态位守卫进程的“是否正在安装”判断
/// （status::Status::Installing 会被失败路径/其它流程改写，不能作为互斥依据），
/// 改用独立的进程内互斥锁覆盖完整安装生命周期，避免两路并发 install 的
/// TOCTOU 与安装失败后状态卡死导致后续请求被静默跳过。
static INSTALL_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn install_lock() -> &'static tokio::sync::Mutex<()> {
    INSTALL_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// 安装失败后把状态从 Installing 复位，避免后续调用被“正在安装”卡死。
/// 仅在失败路径调用；成功路径保持原有状态语义（由前端随后 launch 续接）。
fn reset_install_status(app_handle: &AppHandle) {
    workflow::status::set_status(workflow::status::Status::Stopped);
    workflow::status::emit_status(app_handle);
}

/// 按当前设置同步命令行集成（shim + PATH 注册）。
///
/// 安装/更新流程的收尾步骤，失败只记日志、不阻断主流程。
fn sync_cli_link(app_handle: &AppHandle) {
    let setting = config::get_store_dat_setting(app_handle);
    let result = if setting.cli_link_enabled {
        cli::ensure(app_handle)
    } else {
        cli::remove(app_handle)
    };
    if let Err(e) = result {
        log::warn!("cli link sync failed: {e}");
    }
}

/// 一键安装依赖（Node.js 运行时 + 打包的 Harness 发行版）
///
/// 返回是否真正执行了安装/更新：`true` 表示本次调用落盘了运行时（前端
/// 需重启服务以加载新版本），`false` 表示未发生任何安装（已是最新、记录
/// 自愈，或 GitHub 限流无法校验完整性而保持本地安装——此时前端不应重启、
/// 也不应丢弃“有新版本”提示，而应提示稍后重试）。
///
/// 启动逻辑由前端显式调用 `launch_harness` 完成，避免重复拉起进程。
#[tauri::command]
pub async fn install_dependencies(app_handle: AppHandle) -> Result<bool, String> {
    // 并发/重入防护：使用独立互斥锁而非依赖 Status::Installing——
    // 失败路径会复位状态，若用状态判断则一次失败后所有后续调用都会被
    // “Installation process already running” 静默跳过直到重启应用。
    let Ok(_install_guard) = install_lock().try_lock() else {
        log::info!("Installation process already running, skipping");
        return Ok(false);
    };

    // 本地开发模式不进入 ZIP 更新器，也不伪造发行构建记录。
    if config::local_dev_runtime_dir().is_some() {
        product::validate_installed_runtime(&app_handle)?;
        if !download::Nodejs.check_installed(&app_handle)
            || !download::Pnpm.check_installed(&app_handle)
        {
            return Err("LOCAL_RUNTIME_TOOLS: install Node >=24.9 and pnpm before starting local development".into());
        }
        product::ensure(&app_handle).await?;
        let mut setting = config::get_store_dat_setting(&app_handle);
        setting.installed = true;
        config::set_store_dat_setting(&app_handle, setting);
        return Ok(false);
    }

    // 以实际安装状态为准：本地安装与 GitHub 最新 release 的 commit hash
    // 不一致时，说明上游 pkg 有更新/修复，需要自动重新下载。
    let node_ok = download::Nodejs.check_installed(&app_handle);
    let dsh_files_ok = download::Dsh.check_installed(&app_handle);
    // pnpm 是 dsh plugin 子命令的运行时依赖（v0.3.0 起随环境安装）；老版本
    // 升级后 `installed` 已为 true 会跳过环境安装，捆绑 pnpm 可能从未落盘，
    // 需一并纳入"已就绪"判定，缺失时由 workflow::install 按任务补齐。
    let pnpm_ok = download::Pnpm.check_installed(&app_handle);
    // JoyHouse 产品只跟随随应用签名分发的运行时 pin，不查询 GitHub `latest`。
    let dsh_release = product::runtime_release(&app_handle)?;
    let installed_matches_product = product::validate_installed_runtime(&app_handle).is_ok();

    // 实际文件与产品构建匹配时可以恢复丢失的安装记录；来源或版本变化必须先升级。
    if node_ok && dsh_files_ok && pnpm_ok && installed_matches_product {
        let setting = config::get_store_dat_setting(&app_handle);
        if !setting.installed {
            product::ensure(&app_handle).await?;
            log::info!(
                "Runtime files already present although store says not installed, healing installed flag"
            );
            let mut setting = config::get_store_dat_setting(&app_handle);
            setting.installed = true;
            config::set_store_dat_setting(&app_handle, setting);
            sync_cli_link(&app_handle);
            return Ok(false);
        }
    }

    // 已安装文件在盘时，用 resolve_update 甄别「记录滞后」与「真更新」：
    // 记录滞后（HealUpToDate）只修正 store 记录、绝不整包重下。否则会把一个
    // 可用的 node_modules 整目录删除重解压，Windows 上原生模块 DLL 锁/重解压
    // 很容易留下破损安装，导致启动报找不到 @deepseek-ai/dsh-client-ui-settings
    // 或 HARNESS_NOT_FOUND。仅在真更新（UpdateAvailable）时才允许重新下载。
    let dsh_need_install = if dsh_files_ok && installed_matches_product {
        let record_commit = config::get_dsh_pkg_commit(&app_handle);
        let record_tag = config::get_dsh_pkg_tag(&app_handle);
        let installed_version = config::get_dsh_version(&app_handle);
        match download::resolve_update(
            record_commit.as_deref(),
            record_tag.as_deref(),
            installed_version.as_deref(),
            &dsh_release,
            &[],
        ) {
            // 安装文件已是最新 release，只是记录滞后：修正记录后下次
            // 启动直接走 commit 快速比对，不再误判、也绝不整包重下
            download::UpdateCheck::UpToDate | download::UpdateCheck::HealUpToDate => {
                if record_commit.as_deref() != Some(dsh_release.commit.as_str()) {
                    log::info!(
                            "Installed Harness files already at latest release, healing stale record: {} ({})",
                            dsh_release.tag,
                            dsh_release.commit
                        );
                    config::set_dsh_pkg_commit(&app_handle, dsh_release.commit.clone());
                    config::set_dsh_pkg_tag(&app_handle, dsh_release.tag.clone());
                }
                false
            }
            download::UpdateCheck::UpdateAvailable => true,
        }
    } else {
        // 核心缺失、版本未知或与产品 pin 不同，均不能靠历史 commit 记录跳过安装。
        true
    };

    if node_ok && !dsh_need_install && pnpm_ok {
        product::ensure(&app_handle).await?;
        log::info!("Dependencies already installed and up to date, skipping installation");
        let mut setting = config::get_store_dat_setting(&app_handle);
        if !setting.installed {
            setting.installed = true;
            config::set_store_dat_setting(&app_handle, setting);
        }
        sync_cli_link(&app_handle);
        return Ok(false);
    }

    log::info!("Dependencies missing or outdated, starting installation process");
    workflow::status::set_status(workflow::status::Status::Installing);
    workflow::status::emit_status(&app_handle);
    // 返回 dsh 是否真正落盘更新：仅重装 Node/pnpm 或全部任务被跳过（例如
    // 版本相同仅记录滞后）时为 false，前端据此决定是否重启页面/保留更新提示
    let updated = match workflow::install(&app_handle, dsh_release).await {
        Ok(updated) => updated,
        Err(e) => {
            // 安装失败把状态复位，避免后续 install_dependencies 命中
            // “正在安装”被静默跳过（否则必须重启应用才能重试）
            log::error!("Installation failed, resetting status: {e}");
            reset_install_status(&app_handle);
            return Err(e);
        }
    };
    if let Err(e) = product::ensure(&app_handle).await {
        log::error!("JoyHouse product profile installation failed: {e}");
        reset_install_status(&app_handle);
        return Err(e);
    }
    log::debug!("Installation completed, marked as installed");
    let mut setting = config::get_store_dat_setting(&app_handle);
    setting.installed = true;
    config::set_store_dat_setting(&app_handle, setting);
    sync_cli_link(&app_handle);
    Ok(updated)
}

/// 静默检查是否有新版 Harness 可用（只查不装，供进入页面后后台调用）
///
/// 以“实际安装文件”为准核对，而不是只看本地记录：记录可能因安装时 API
/// 失败或外围途径更新而滞后于文件，此时修正记录并免打扰；同版本热修
/// （版本相同但 commit 不同）仍正常提示。
#[tauri::command]
pub async fn check_dsh_update(
    app_handle: AppHandle,
) -> Result<Option<download::LatestDshPkg>, String> {
    if config::local_dev_runtime_dir().is_some() {
        product::validate_installed_runtime(&app_handle)?;
        return Ok(None);
    }
    // 本地没有安装时无需提示更新
    let dsh_files_ok = download::Dsh.check_installed(&app_handle);
    if !dsh_files_ok {
        return Ok(None);
    }

    let latest = product::runtime_release(&app_handle)?;
    if product::validate_installed_runtime(&app_handle).is_err() {
        return Ok(Some(latest));
    }
    let record_commit = config::get_dsh_pkg_commit(&app_handle);
    let record_tag = config::get_dsh_pkg_tag(&app_handle);
    let installed_version = config::get_dsh_version(&app_handle);

    match download::resolve_update(
        record_commit.as_deref(),
        record_tag.as_deref(),
        installed_version.as_deref(),
        &latest,
        &[],
    ) {
        download::UpdateCheck::UpToDate => Ok(None),
        download::UpdateCheck::UpdateAvailable => Ok(Some(latest)),
        download::UpdateCheck::HealUpToDate => {
            // 安装文件已是最新 release，只是记录滞后：修正记录后下次启动
            // 直接走 commit 比对快速路径，不再误报
            log::info!(
                "Installed Harness files already at latest release, healing stale record: {} ({})",
                latest.tag,
                latest.commit
            );
            config::set_dsh_pkg_commit(&app_handle, latest.commit.clone());
            config::set_dsh_pkg_tag(&app_handle, latest.tag.clone());
            Ok(None)
        }
    }
}

/// 启动 Harness 服务
#[tauri::command]
pub async fn launch_harness(app_handle: AppHandle) -> Result<(), String> {
    workflow::launch(app_handle).await
}

/// 停止 Harness 服务
#[tauri::command]
pub async fn shutdown_harness(app_handle: AppHandle) -> Result<(), String> {
    workflow::stop(app_handle).await
}

/// 重启 Harness 服务
#[tauri::command]
pub async fn restart_harness(app_handle: AppHandle) -> Result<(), String> {
    workflow::restart(app_handle).await
}

/// 获取当前 Harness 服务状态
#[tauri::command]
pub fn get_dsh_status() -> workflow::status::Status {
    workflow::status::get_status()
}

/// 运行时文件齐全且实际 DSH 版本匹配产品 pin（纯本地检查、无网络）。
///
/// 判定条件与 `install_dependencies` 的「启动自愈」捷径完全一致：桌面端自更新
/// （MSI 强杀进程）后 store 可能被复位或损坏显示「未安装」，但运行时文件其实
/// 已就绪——此时前端跳过安装/下载界面，交给 install_dependencies 内部自愈
/// 补记 installed 后直接启动，避免自动重开时闪现误导用户的安装界面。
#[tauri::command]
pub fn runtime_ready(app_handle: AppHandle) -> Result<bool, String> {
    config::product_manifest(&app_handle)?;
    if config::local_dev_runtime_dir().is_some() {
        product::validate_installed_runtime(&app_handle)?;
    }
    Ok(download::Nodejs.check_installed(&app_handle)
        && download::Dsh.check_installed(&app_handle)
        && download::Pnpm.check_installed(&app_handle)
        && product::validate_installed_runtime(&app_handle).is_ok())
}

#[cfg(test)]
mod tests {
    use super::install_lock;

    #[test]
    fn install_lock_is_exclusive_while_held() {
        let lock = install_lock();
        // 首持获得锁
        let guard = lock.try_lock();
        assert!(guard.is_ok());
        // 未释放前再次 try_lock 应失败，排除并发/重入（这正是替换 Status::Installing 守卫的目的）
        assert!(lock.try_lock().is_err());
        // 释放后可重新获取
        drop(guard);
        assert!(lock.try_lock().is_ok());
    }
}
