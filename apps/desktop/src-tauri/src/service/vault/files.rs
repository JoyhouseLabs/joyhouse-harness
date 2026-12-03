//! vault 文件系统操作与路径守卫。
//!
//! vault 是用户可见的普通 Markdown 文件夹（Obsidian 兼容）。所有来自前端的
//! 相对路径都先经 `split_rel_path` 组件级白名单校验（拒绝 `..`、绝对路径、
//! `.` 开头组件、反斜杠、冒号与超长/超深路径），再由 `safe_join` 在拼接后对
//! 父目录做 canonicalize + 前缀校验，拦住指向 vault 外的符号链接。
//!
//! 约定：
//! - 相对路径一律用 `/` 分隔（跨平台一致，Windows 上也如此）；
//! - `.` 开头的文件/目录（`.trash`、`.obsidian`、原子写临时文件）对列举与
//!   读写 API 均不可见、不可操作；
//! - 删除不是物理删除：移入 vault 内 `.trash/<时间戳>-<原名>`，可手工找回。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use tauri::{AppHandle, Manager};

/// 单篇笔记内容上限（写入与读取）。
pub const MAX_NOTE_BYTES: u64 = 2 * 1024 * 1024;
/// 附件（图片）写入上限，解码后字节数。
pub const MAX_ASSET_BYTES: usize = 10 * 1024 * 1024;
/// 目录树列举上限（超出即截断，防止误选超大目录拖垮 UI）。
pub const MAX_WALK_ENTRIES: usize = 10_000;
/// 相对路径最大深度。
const MAX_DEPTH: usize = 16;
/// 单个路径组件最大长度。
const MAX_SEGMENT_LEN: usize = 255;

/// vault 内可见且可操作的图片附件扩展名（svg 因可携带脚本被排除）。
pub const ASSET_EXTS: [&str; 6] = ["png", "jpg", "jpeg", "gif", "webp", "avif"];

/// 首次创建 vault 时写入的欢迎笔记（演示 wikilink、标签与目录约定）。
const WELCOME_NOTE: &str = "\
---
tags: [指南]
---

# 开始使用

这是你的 JoyHouse 知识库。整个文件夹就是普通的 Markdown 文件，可以用
Obsidian 直接打开继续使用。

## 基本约定

- `notes/` 存放长期笔记，`inbox/` 存放尚未整理的快速笔记；
- `attachments/` 存放图片等附件，`templates/` 存放模板；
- 用 `[[笔记名]]` 建立链接，行首或空格后的 `#标签` 归类；
- 删除的笔记进入 `.trash/`，需要时可以手工找回。

## 试一试

- 链接到 [[每日记录]]（不存在的笔记会显示为未解析，点击即可创建）；
- 给笔记加上标签，例如 #工作 或 #灵感 ；
- 在右侧面板查看反向链接与子笔记。

> 知识库的层级不靠深文件夹：用链接组织内容，文件夹只做粗分类。
";

/// 当前配置的 vault 根目录（canonicalize 后的绝对路径）。
pub fn vault_root(app_handle: &AppHandle) -> Result<PathBuf, String> {
    let setting = crate::config::get_store_dat_setting(app_handle);
    let Some(raw) = setting.vault_root else {
        return Err("VAULT_NOT_CONFIGURED: knowledge vault is not configured".to_string());
    };
    let root = PathBuf::from(&raw);
    if !root.is_dir() {
        return Err(format!(
            "VAULT_ROOT_MISSING: vault root no longer exists: {raw}"
        ));
    }
    root.canonicalize()
        .map_err(|e| format!("VAULT_ROOT_RESOLVE_FAILED: {e}"))
}

/// 默认 vault 位置：应用数据目录下的 `vault`（用户可随时切换到任意文件夹）。
pub fn default_vault_root(app_handle: &AppHandle) -> PathBuf {
    app_handle
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("vault")
}

/// 校验 vault 相对路径，返回逐级组件。
///
/// 拒绝：空、绝对路径、反斜杠、NUL、冒号（Windows 保留）、`.`/`..`、以 `.`
/// 开头的组件（保护 `.trash`/`.obsidian`）、空组件、超长与超深路径。
pub fn split_rel_path(rel: &str) -> Result<Vec<String>, String> {
    if rel.is_empty() {
        return Err("VAULT_PATH_REJECTED: path is empty".to_string());
    }
    if rel.len() > 1024 {
        return Err("VAULT_PATH_REJECTED: path too long".to_string());
    }
    if rel.starts_with('/') || rel.contains('\\') || rel.contains('\0') || rel.contains(':') {
        return Err(format!("VAULT_PATH_REJECTED: forbidden path: {rel}"));
    }
    let mut parts = Vec::new();
    for segment in rel.split('/') {
        if segment.is_empty() {
            return Err("VAULT_PATH_REJECTED: empty path segment".to_string());
        }
        if segment == "." || segment == ".." || segment.starts_with('.') {
            return Err(format!(
                "VAULT_PATH_REJECTED: dot-prefixed segment is not addressable: {segment}"
            ));
        }
        if segment.len() > MAX_SEGMENT_LEN {
            return Err("VAULT_PATH_REJECTED: segment too long".to_string());
        }
        parts.push(segment.to_string());
    }
    if parts.len() > MAX_DEPTH {
        return Err("VAULT_PATH_REJECTED: path too deep".to_string());
    }
    Ok(parts)
}

/// 把相对路径安全拼接到 vault 根内。
///
/// 组件校验通过后，若目标已存在则 canonicalize 复查仍在根内；否则校验父目录
/// （父目录可能尚不存在，由写操作先行 `create_dir_all`，再走本函数复查）。
pub fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let parts = split_rel_path(rel)?;
    let root_real = root
        .canonicalize()
        .map_err(|e| format!("VAULT_ROOT_RESOLVE_FAILED: {e}"))?;
    let mut path = root_real.clone();
    for part in &parts {
        path.push(part);
    }
    if path.exists() {
        let real = path
            .canonicalize()
            .map_err(|e| format!("VAULT_PATH_RESOLVE_FAILED: {e}"))?;
        if !real.starts_with(&root_real) {
            return Err(format!(
                "VAULT_PATH_ESCAPE_REJECTED: {rel} resolves outside the vault"
            ));
        }
        return Ok(real);
    }
    let parent = path
        .parent()
        .ok_or_else(|| "VAULT_PATH_REJECTED: path has no parent".to_string())?
        .to_path_buf();
    if parent.exists() {
        let parent_real = parent
            .canonicalize()
            .map_err(|e| format!("VAULT_PATH_RESOLVE_FAILED: {e}"))?;
        if !parent_real.starts_with(&root_real) {
            return Err(format!(
                "VAULT_PATH_ESCAPE_REJECTED: {rel} resolves outside the vault"
            ));
        }
    }
    Ok(path)
}

/// 按校验过的组件链创建父目录并复查 canonicalize 仍在根内（写操作前置）。
pub fn ensure_parent_dir(root_real: &Path, target: &Path) -> Result<(), String> {
    let Some(parent) = target.parent() else {
        return Err("VAULT_PATH_REJECTED: path has no parent".to_string());
    };
    fs::create_dir_all(parent).map_err(|e| format!("VAULT_DIR_CREATE_FAILED: {e}"))?;
    let parent_real = parent
        .canonicalize()
        .map_err(|e| format!("VAULT_PATH_RESOLVE_FAILED: {e}"))?;
    if !parent_real.starts_with(root_real) {
        return Err("VAULT_PATH_ESCAPE_REJECTED: parent escapes vault root".to_string());
    }
    Ok(())
}

/// 目录树条目（vault 相对路径，`/` 分隔）。
pub struct WalkedEntry {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
}

/// 递归列举 vault 内可见内容（跳过 `.` 开头条目与非笔记/附件文件）。
///
/// 超出 `MAX_WALK_ENTRIES` 即静默截断：列举必须永远可完成，UI 端另行提示。
/// 目录符号链接的 DirEntry metadata 不跟随链接，`is_dir()` 为假且通常过不了
/// 扩展名过滤，自然跳过；具名 `*.md` 链接的读取会被 `safe_join` 拦截。
pub fn walk_vault(root: &Path) -> Result<Vec<WalkedEntry>, String> {
    let root_real = root
        .canonicalize()
        .map_err(|e| format!("VAULT_ROOT_RESOLVE_FAILED: {e}"))?;
    let mut out = Vec::new();
    walk_dir(&root_real, "", 0, &mut out);
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

fn walk_dir(dir: &Path, prefix: &str, depth: usize, out: &mut Vec<WalkedEntry>) {
    if depth > MAX_DEPTH || out.len() > MAX_WALK_ENTRIES {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() > MAX_WALK_ENTRIES {
            return;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let rel = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            out.push(WalkedEntry {
                path: rel.clone(),
                name: name.clone(),
                is_dir: true,
                size: 0,
                modified_ms: mtime_ms(&meta),
            });
            walk_dir(&entry.path(), &rel, depth + 1, out);
        } else {
            if !is_note_name(&name) && !is_asset_name(&name) {
                continue;
            }
            out.push(WalkedEntry {
                path: rel,
                name,
                is_dir: false,
                size: meta.len(),
                modified_ms: mtime_ms(&meta),
            });
        }
    }
}

pub fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 文件名扩展名（小写；无扩展名返回空串）。
pub fn extension_of(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

pub fn is_note_name(name: &str) -> bool {
    extension_of(name) == "md"
}

pub fn is_asset_name(name: &str) -> bool {
    ASSET_EXTS.contains(&extension_of(name).as_str())
}

pub fn asset_mime(name: &str) -> Option<&'static str> {
    match extension_of(name).as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

/// 临时文件 + rename 原子写入（临时文件以 `.` 开头，不进入列举）。
pub fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = target
        .parent()
        .ok_or_else(|| "VAULT_WRITE_FAILED: path has no parent".to_string())?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "VAULT_WRITE_FAILED: path is not utf-8".to_string())?;
    let tmp = dir.join(format!(".tmp-{name}-{}", std::process::id()));
    if let Err(e) = fs::write(&tmp, bytes) {
        return Err(format!("VAULT_WRITE_FAILED: {e}"));
    }
    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("VAULT_WRITE_FAILED: {e}"));
    }
    Ok(())
}

/// 把目标移入 `.trash/<毫秒时间戳>-<原名>`。不物理删除，可手工找回。
pub fn move_to_trash(root: &Path, target: &Path) -> Result<(), String> {
    let trash = root.join(".trash");
    fs::create_dir_all(&trash).map_err(|e| format!("VAULT_TRASH_FAILED: {e}"))?;
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "VAULT_TRASH_FAILED: path is not utf-8".to_string())?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let mut dest = trash.join(format!("{stamp}-{name}"));
    let mut counter = 1;
    while dest.exists() {
        dest = trash.join(format!("{stamp}-{name}-{counter}"));
        counter += 1;
    }
    fs::rename(target, dest).map_err(|e| format!("VAULT_TRASH_FAILED: {e}"))
}

/// 目录内唯一笔记名：`<stem>.md`，冲突时 `<stem> (n).md`。
pub fn unique_note_name(dir: &Path, stem: &str) -> String {
    let direct = format!("{stem}.md");
    if !dir.join(&direct).exists() {
        return direct;
    }
    for n in 2..1000u32 {
        let candidate = format!("{stem} ({n}).md");
        if !dir.join(&candidate).exists() {
            return candidate;
        }
    }
    direct
}

/// 首次创建 vault：目录为空（或不存在）时建立初始结构与欢迎笔记。
/// 已有内容（包括 Obsidian 已使用的 vault）不做任何写入，返回 `false`。
pub fn scaffold_fresh_vault(root: &Path) -> Result<bool, String> {
    if root.exists() {
        let has_visible_content = fs::read_dir(root)
            .map_err(|e| format!("VAULT_ROOT_READ_FAILED: {e}"))?
            .any(|entry| {
                entry
                    .map(|e| !e.file_name().to_string_lossy().starts_with('.'))
                    .unwrap_or(false)
            });
        if has_visible_content {
            return Ok(false);
        }
    } else {
        fs::create_dir_all(root).map_err(|e| format!("VAULT_ROOT_CREATE_FAILED: {e}"))?;
    }
    for dir in ["inbox", "notes", "attachments", "templates"] {
        fs::create_dir_all(root.join(dir))
            .map_err(|e| format!("VAULT_ROOT_CREATE_FAILED: {e}"))?;
    }
    fs::write(root.join("notes").join("开始使用.md"), WELCOME_NOTE)
        .map_err(|e| format!("VAULT_ROOT_CREATE_FAILED: {e}"))?;
    Ok(true)
}

/// 读取附件并编码为 data URL（自定义协议被 iframe 环境阻止时的回退通道）。
pub fn read_asset_data_url(root: &Path, rel: &str) -> Result<String, String> {
    let path = safe_join(root, rel)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "VAULT_ASSET_READ_FAILED: path is not utf-8".to_string())?;
    let mime = asset_mime(name)
        .ok_or_else(|| format!("VAULT_ASSET_REJECTED: unsupported asset type: {rel}"))?;
    let bytes = fs::read(&path).map_err(|e| format!("VAULT_ASSET_READ_FAILED: {e}"))?;
    if bytes.len() > MAX_ASSET_BYTES {
        return Err(format!(
            "VAULT_ASSET_TOO_LARGE: asset exceeds {MAX_ASSET_BYTES} bytes"
        ));
    }
    Ok(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}

/// 写入附件（base64 输入，仅图片扩展名白名单）。
pub fn write_asset_bytes(root: &Path, rel: &str, data_base64: &str) -> Result<(), String> {
    if !is_asset_name(rel) {
        return Err(format!(
            "VAULT_ASSET_REJECTED: only image attachments are supported: {rel}"
        ));
    }
    let bytes = BASE64
        .decode(data_base64.trim())
        .map_err(|e| format!("VAULT_ASSET_DECODE_FAILED: {e}"))?;
    if bytes.len() > MAX_ASSET_BYTES {
        return Err(format!(
            "VAULT_ASSET_TOO_LARGE: asset exceeds {MAX_ASSET_BYTES} bytes"
        ));
    }
    let target = safe_join(root, rel)?;
    let root_real = root
        .canonicalize()
        .map_err(|e| format!("VAULT_ROOT_RESOLVE_FAILED: {e}"))?;
    ensure_parent_dir(&root_real, &target)?;
    atomic_write(&target, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "joyhouse-vault-{tag}-{}-{}",
            std::process::id(),
            tag.len()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn split_rel_path_rejects_traversal_and_hidden() {
        for bad in [
            "",
            "/abs",
            "..",
            "a/../b",
            "./a",
            ".trash/x",
            "a/.hidden",
            "a\\b",
            "a:b",
            "a//b",
            "a/",
        ] {
            assert!(split_rel_path(bad).is_err(), "should reject {bad:?}");
        }
        let ok = split_rel_path("notes/项目 A/report.md").unwrap();
        assert_eq!(ok, vec!["notes", "项目 A", "report.md"]);
        assert!(split_rel_path("a/b.txt").is_ok());
    }

    #[test]
    fn safe_join_blocks_symlink_escape() {
        let base = temp_root("symlink");
        let root = base.join("vault");
        fs::create_dir_all(root.join("notes")).unwrap();
        let outside = base.join("outside");
        fs::create_dir_all(&outside).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("notes").join("escape")).unwrap();
            // 已存在的符号链接目录：join 到其下的文件会 canonicalize 到根外
            fs::write(outside.join("x.md"), "x").unwrap();
            let err = safe_join(&root, "notes/escape/x.md");
            assert!(err.is_err());
        }
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn atomic_write_and_trash_roundtrip() {
        let base = temp_root("atomic");
        let root = base.join("vault");
        fs::create_dir_all(root.join("notes")).unwrap();
        let target = root.join("notes").join("a.md");
        atomic_write(&target, b"hello").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "hello");
        move_to_trash(&root, &target).unwrap();
        assert!(!target.exists());
        assert!(root.join(".trash").exists());
        let trashed: Vec<_> = fs::read_dir(root.join(".trash"))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(trashed.len(), 1);
        assert!(trashed[0].file_name().to_string_lossy().ends_with("-a.md"));
        // trash 内文件不出现在列举中
        let listed = walk_vault(&root).unwrap();
        assert!(listed.iter().all(|e| !e.path.contains(".trash")));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn scaffold_only_touches_empty_root() {
        let base = temp_root("scaffold");
        let root = base.join("vault");
        assert!(scaffold_fresh_vault(&root).unwrap());
        assert!(root.join("notes").join("开始使用.md").exists());
        // 已有内容 → 不再写入
        assert!(!scaffold_fresh_vault(&root).unwrap());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn unique_note_name_increments() {
        let base = temp_root("unique");
        fs::create_dir_all(&base).unwrap();
        assert_eq!(unique_note_name(&base, "笔记"), "笔记.md");
        fs::write(base.join("笔记.md"), "x").unwrap();
        assert_eq!(unique_note_name(&base, "笔记"), "笔记 (2).md");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn walk_skips_unknown_and_hidden_files() {
        let base = temp_root("walk");
        let root = base.join("vault");
        fs::create_dir_all(root.join("notes")).unwrap();
        fs::create_dir_all(root.join(".obsidian")).unwrap();
        fs::write(root.join("notes").join("a.md"), "a").unwrap();
        fs::write(root.join("notes").join("b.txt"), "b").unwrap();
        fs::write(root.join(".obsidian").join("config.json"), "{}").unwrap();
        fs::write(root.join("notes").join("c.png"), "png").unwrap();
        let listed: Vec<String> = walk_vault(&root)
            .unwrap()
            .into_iter()
            .filter(|e| !e.is_dir)
            .map(|e| e.path)
            .collect();
        assert_eq!(listed, vec!["notes/a.md", "notes/c.png"]);
        let _ = fs::remove_dir_all(&base);
    }
}
