//! 知识库 vault 服务：对外（bridge 层）的编排入口。
//!
//! vault 是用户可见的本地 Markdown 文件夹（Obsidian 兼容）。本模块组合
//! `files`（路径守卫与文件操作）、`index`（链接图）、`search`（检索）与
//! `protocol`（vault:// 资产协议），并负责 vault 根目录的持久化
//! （`Setting.vault_root`）。除协议回调外所有函数为同步阻塞实现，
//! 由 bridge 层的 `spawn_blocking` 包装执行。

pub mod files;
pub mod index;
pub mod protocol;
pub mod search;
pub mod sync;

use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use tauri::AppHandle;

use files::WalkedEntry;
use index::VaultIndex;
use search::VaultSearchHit;

/// vault 可用状态（`configured=false` 时客户端进入创建/选择流程）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    pub note_count: usize,
}

/// 目录树条目（`kind`: `file` | `dir`）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultEntry {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub size: u64,
    pub modified_ms: u64,
}

/// 笔记内容读取结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultFile {
    pub path: String,
    pub content: String,
    pub size: u64,
    pub modified_ms: u64,
}

/// 附件读取结果（data URL 形式，协议通道被阻止时的回退）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultAsset {
    pub path: String,
    pub data_url: String,
}

fn status_unconfigured() -> VaultStatus {
    VaultStatus {
        configured: false,
        root: None,
        note_count: 0,
    }
}

/// 查询 vault 状态：已配置且根目录存在时返回真实统计，否则按未配置处理。
pub fn status(app_handle: &AppHandle) -> Result<VaultStatus, String> {
    let Ok(root) = files::vault_root(app_handle) else {
        return Ok(status_unconfigured());
    };
    let note_count = files::walk_vault(&root)?
        .into_iter()
        .filter(|e| !e.is_dir && files::is_note_name(&e.name))
        .count();
    Ok(VaultStatus {
        configured: true,
        root: Some(root.to_string_lossy().to_string()),
        note_count,
    })
}

/// 设置 vault 根目录：`None` 用默认位置（应用数据目录下 `vault`），目录为空时
/// 建立初始结构；canonicalize 后写入 `Setting`。
pub fn set_root(app_handle: &AppHandle, path: Option<String>) -> Result<VaultStatus, String> {
    let root = match path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        Some(raw) => {
            let candidate = PathBuf::from(raw);
            if !candidate.is_absolute() {
                return Err(format!(
                    "VAULT_ROOT_REJECTED: vault root must be an absolute path: {raw}"
                ));
            }
            if !candidate.exists() {
                fs::create_dir_all(&candidate)
                    .map_err(|e| format!("VAULT_ROOT_CREATE_FAILED: {e}"))?;
            }
            if !candidate.is_dir() {
                return Err(format!("VAULT_ROOT_REJECTED: not a directory: {raw}"));
            }
            candidate
        }
        None => files::default_vault_root(app_handle),
    };
    files::scaffold_fresh_vault(&root)?;
    let real = root
        .canonicalize()
        .map_err(|e| format!("VAULT_ROOT_RESOLVE_FAILED: {e}"))?;
    let mut setting = crate::config::get_store_dat_setting(app_handle);
    setting.vault_root = Some(real.to_string_lossy().to_string());
    crate::config::set_store_dat_setting(app_handle, setting);
    status(app_handle)
}

fn to_entry(entry: &WalkedEntry) -> VaultEntry {
    VaultEntry {
        path: entry.path.clone(),
        name: entry.name.clone(),
        kind: if entry.is_dir { "dir" } else { "file" }.to_string(),
        size: entry.size,
        modified_ms: entry.modified_ms,
    }
}

pub fn list(app_handle: &AppHandle) -> Result<Vec<VaultEntry>, String> {
    let root = files::vault_root(app_handle)?;
    Ok(files::walk_vault(&root)?.iter().map(to_entry).collect())
}

pub fn read(app_handle: &AppHandle, rel: &str) -> Result<VaultFile, String> {
    let root = files::vault_root(app_handle)?;
    if !files::is_note_name(rel) {
        return Err(format!("VAULT_READ_REJECTED: not a markdown note: {rel}"));
    }
    let path = files::safe_join(&root, rel)?;
    let meta = fs::metadata(&path).map_err(|e| format!("VAULT_READ_FAILED: {e}"))?;
    if meta.len() > files::MAX_NOTE_BYTES {
        return Err(format!(
            "VAULT_NOTE_TOO_LARGE: note exceeds {} bytes",
            files::MAX_NOTE_BYTES
        ));
    }
    let content =
        fs::read_to_string(&path).map_err(|e| format!("VAULT_READ_FAILED: {e}"))?;
    Ok(VaultFile {
        path: rel.to_string(),
        content,
        size: meta.len(),
        modified_ms: files::mtime_ms(&meta),
    })
}

/// 编辑器读入后文件可能被外部软件改变，覆盖前保留外部内容作为冲突副本。
pub fn write_guarded(app_handle: &AppHandle, rel: &str, content: &str, expected: Option<&str>) -> Result<(), String> {
    if !files::is_note_name(rel) || content.len() as u64 > files::MAX_NOTE_BYTES { return Err("VAULT_WRITE_REJECTED: invalid note".into()); }
    let root = files::vault_root(app_handle)?;
    if let Some(previous) = expected {
        if let Some(current) = sync::engine::read_local(&root, rel)? {
            if current != previous.as_bytes() && current != content.as_bytes() {
                sync::engine::preserve(&root, rel, "conflict", &current)?;
            }
        }
    }
    write(app_handle, rel, content)
}

pub fn write(app_handle: &AppHandle, rel: &str, content: &str) -> Result<(), String> {
    let root = files::vault_root(app_handle)?;
    if !files::is_note_name(rel) {
        return Err(format!("VAULT_WRITE_REJECTED: not a markdown note: {rel}"));
    }
    if content.len() as u64 > files::MAX_NOTE_BYTES {
        return Err(format!(
            "VAULT_NOTE_TOO_LARGE: note exceeds {} bytes",
            files::MAX_NOTE_BYTES
        ));
    }
    let target = files::safe_join(&root, rel)?;
    let root_real = root
        .canonicalize()
        .map_err(|e| format!("VAULT_ROOT_RESOLVE_FAILED: {e}"))?;
    files::ensure_parent_dir(&root_real, &target)?;
    files::atomic_write(&target, content.as_bytes())
}

/// 在 `dir_rel`（空串 = vault 根）下创建唯一命名的新笔记，返回相对路径。
pub fn create(app_handle: &AppHandle, dir_rel: &str, name: &str) -> Result<String, String> {
    let root = files::vault_root(app_handle)?;
    let dir_rel = dir_rel.trim();
    if !dir_rel.is_empty() {
        files::split_rel_path(dir_rel)?;
    }
    // 笔记名单组件校验（不允许路径分隔符），去 .md 后按唯一名规则补全
    let stem_raw = name.trim().trim_end_matches(".md");
    files::split_rel_path(stem_raw)?;
    let stem = if stem_raw.is_empty() { "未命名笔记" } else { stem_raw };
    let dir = if dir_rel.is_empty() {
        root.clone()
    } else {
        files::safe_join(&root, dir_rel)?
    };
    if !dir.is_dir() {
        return Err(format!("VAULT_DIR_MISSING: directory does not exist: {dir_rel}"));
    }
    let file_name = files::unique_note_name(&dir, stem);
    let rel = if dir_rel.is_empty() {
        file_name.clone()
    } else {
        format!("{dir_rel}/{file_name}")
    };
    let target = dir.join(&file_name);
    files::atomic_write(&target, format!("# {stem}\n\n").as_bytes())?;
    Ok(rel)
}

/// 同目录重命名（笔记或附件）。笔记未写 `.md` 后缀时自动补全。
pub fn rename(app_handle: &AppHandle, rel: &str, new_name: &str) -> Result<String, String> {
    let root = files::vault_root(app_handle)?;
    let target = files::safe_join(&root, rel)?;
    let new_name = new_name.trim();
    files::split_rel_path(new_name)?;
    let was_note = files::is_note_name(rel);
    let final_name = if was_note && !files::is_note_name(new_name) {
        format!("{new_name}.md")
    } else {
        new_name.to_string()
    };
    if was_note && !files::is_note_name(&final_name) {
        return Err(format!("VAULT_RENAME_REJECTED: notes must keep .md: {final_name}"));
    }
    if !was_note && !files::is_asset_name(&final_name) {
        return Err(format!(
            "VAULT_RENAME_REJECTED: unsupported asset type: {final_name}"
        ));
    }
    let parent = target
        .parent()
        .ok_or_else(|| "VAULT_RENAME_FAILED: path has no parent".to_string())?;
    let dest = parent.join(&final_name);
    if dest.exists() && dest != target {
        return Err(format!(
            "VAULT_NAME_TAKEN: {final_name} already exists in this folder"
        ));
    }
    fs::rename(&target, &dest).map_err(|e| format!("VAULT_RENAME_FAILED: {e}"))?;
    Ok(rel
        .rsplit_once('/')
        .map(|(dir, _)| format!("{dir}/{final_name}"))
        .unwrap_or(final_name))
}

/// 移入 `.trash/`（可找回，不物理删除）。返回被移动条目的原相对路径。
pub fn delete(app_handle: &AppHandle, rel: &str) -> Result<(), String> {
    let root = files::vault_root(app_handle)?;
    let target = files::safe_join(&root, rel)?;
    if !target.exists() {
        return Err(format!("VAULT_DELETE_FAILED: target does not exist: {rel}"));
    }
    files::move_to_trash(&root, &target)
}

pub fn build_index(app_handle: &AppHandle) -> Result<VaultIndex, String> {
    let root = files::vault_root(app_handle)?;
    index::build_index(&root)
}

pub fn search(app_handle: &AppHandle, query: &str) -> Result<Vec<VaultSearchHit>, String> {
    let root = files::vault_root(app_handle)?;
    search::search(&root, query)
}

pub fn read_asset(app_handle: &AppHandle, rel: &str) -> Result<VaultAsset, String> {
    let root = files::vault_root(app_handle)?;
    Ok(VaultAsset {
        path: rel.to_string(),
        data_url: files::read_asset_data_url(&root, rel)?,
    })
}

pub fn write_asset(app_handle: &AppHandle, rel: &str, data_base64: &str) -> Result<(), String> {
    let root = files::vault_root(app_handle)?;
    files::write_asset_bytes(&root, rel, data_base64)
}
