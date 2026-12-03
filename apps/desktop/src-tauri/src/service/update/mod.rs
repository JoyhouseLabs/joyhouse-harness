//! 桌面应用自更新模块。
//!
//! 与 `dsh` 内核更新（`download` 模块）不同，这里负责「JoyHouse 桌面端」
//! 自身的更新：查询 GitHub Release 的最新版本、下载安装包、并交给系统打开安装器。
//!
//! 设计考量：
//! - 每次「检查更新」都实时向 GitHub 查询最新 Release（不做缓存），保证看到的
//!   永远是最新发布，不会因上传期间的旧结果而误判「已是最新」。
//! - 通过 GitHub 的 **HTML/atom 页面**（releases.atom、expanded_assets）而非
//!   api.github.com 查询，绕开未认证 API 60 次/小时/IP 的限流。
//! - 安装包下载到 AppData/updates 目录；已存在则视为「已下载」，不再重复拉取。
//! - 打开安装器（exe/msi/dmg 等）交给系统默认处理器（ShellExecute/LaunchServices）。
//!
//! 模块划分（参考 `service/cli/`、`service/download/`）：
//! - [`version`]：版本比较与当前平台安装包资产选择
//! - [`meta`]：GitHub Release 元数据拉取（最新 tag / 资产 / SHA-256 摘要）
//! - [`install`]：安装包下载、完整性校验与打开安装器
//! - [`about`]：About 对话框信息

mod about;
mod install;
mod meta;
mod version;

pub use about::{about, DesktopAboutInfo};
// DesktopDownloadProgress 为对外公开的事件载荷类型（当前链路未直接引用，属有意保留）。
#[allow(unused_imports)]
pub use install::{check, download, open_installer, DesktopDownloadProgress, DesktopUpdateInfo};

/// JoyHouse 发行仓库。正式构建必须显式设置，未设置时自更新保持关闭，避免从
/// 导入历史里的旧桌面仓库下载安装包并覆盖当前产品。
const REPO_URL: &str = if crate::config::ENTERPRISE {
    crate::config::PRODUCT_RELEASE_REPO
} else {
    match option_env!("JOYHOUSE_RELEASE_REPO") { Some(value) => value, None => crate::config::PRODUCT_RELEASE_REPO }
};
/// 版权信息（与 tauri.conf.json bundle.copyright 保持一致）
const COPYRIGHT: &str = "Copyright © 2026 JoyHouse contributors";
/// About 对话框的 "Powered by" 文案
const POWERED_BY: &str = "DeepSeek Harness";

/// 校验并返回桌面发行仓库。空值表示该构建有意关闭自更新；配置错误则明确失败，
/// 不能退回任何历史默认仓库。
fn release_repo_url() -> Result<Option<&'static str>, String> {
    validate_release_repo(REPO_URL)
}

fn validate_release_repo(value: &'static str) -> Result<Option<&'static str>, String> {
    let value = value.trim_end_matches('/');
    if value.is_empty() {
        return Ok(None);
    }
    let Some(path) = value.strip_prefix("https://github.com/") else {
        return Err(
            "UPDATE_CONFIG: JOYHOUSE_RELEASE_REPO must be an https://github.com/owner/repo URL"
                .to_string(),
        );
    };
    let mut parts = path.split('/');
    let owner = parts.next().unwrap_or_default();
    let repo = parts.next().unwrap_or_default();
    if owner.is_empty()
        || repo.is_empty()
        || parts.next().is_some()
        || value.chars().any(char::is_whitespace)
        || value.contains(['?', '#'])
    {
        return Err(
            "UPDATE_CONFIG: JOYHOUSE_RELEASE_REPO must be an https://github.com/owner/repo URL"
                .to_string(),
        );
    }
    Ok(Some(value))
}
/// AppData 下安装包存放目录名
const UPDATES_DIR: &str = "updates";
/// 安装包下载总时长上限（秒）。
///
/// `reqwest` 的 `.timeout()` 是含响应体读取在内的**总**时长。安装包常达数百 MB，
/// 慢镜像下 120s 会掐断合法下载，故放宽到 30 分钟；真正断死的连接会由流读取
/// 报错提前退出，不会真的等到超时。
const DOWNLOAD_TIMEOUT_SECS: u64 = 1800;

#[cfg(test)]
mod tests {
    use super::validate_release_repo;

    #[test]
    fn release_repository_is_explicit_and_scoped() {
        assert_eq!(validate_release_repo("").unwrap(), None);
        assert_eq!(
            validate_release_repo("https://github.com/joyhouse/desktop/").unwrap(),
            Some("https://github.com/joyhouse/desktop")
        );
        assert!(validate_release_repo("http://github.com/joyhouse/desktop").is_err());
        assert!(validate_release_repo("https://github.com/joyhouse/desktop/releases").is_err());
        assert!(validate_release_repo("https://github.com/joyhouse/desktop?x=1").is_err());
    }
}
