//! About 对话框信息：版本来自编译常量，发布时间实时查询最新 Release（不缓存）。

use super::meta::fetch_latest_meta;
use super::version::current_version;
use super::{release_repo_url, COPYRIGHT, POWERED_BY};

/// 关于对话框信息。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopAboutInfo {
    pub version: String,
    pub published_at: String,
    pub copyright: String,
    pub repo: String,
    pub powered_by: String,
    pub updates_enabled: bool,
}

/// 关于信息：版本来自编译常量，发布时间每次实时查询最新 Release（不缓存），
/// 查询失败则留空、不影响展示。
pub async fn about() -> DesktopAboutInfo {
    let repo = release_repo_url().ok().flatten().unwrap_or_default();
    let updates_enabled = !repo.is_empty();
    let published_at = if updates_enabled {
        fetch_latest_meta()
            .await
            .map(|(_, p)| p)
            .unwrap_or_default()
    } else {
        String::new()
    };
    DesktopAboutInfo {
        version: current_version(),
        published_at,
        copyright: COPYRIGHT.to_string(),
        repo: repo.to_string(),
        powered_by: POWERED_BY.to_string(),
        updates_enabled,
    }
}
