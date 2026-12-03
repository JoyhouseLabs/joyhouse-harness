//! 三方同步：以已确认基线识别离线修改，冲突先留副本，再应用云端。
use super::super::files;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Head {
    pub path: String,
    pub rev: u64,
    pub hash: Option<String>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct State {
    pub heads: BTreeMap<String, Head>,
}
#[derive(Debug, Default, Serialize)]
pub struct Report {
    pub uploaded: usize,
    pub downloaded: usize,
    pub conflicts: usize,
}

#[async_trait]
pub trait Remote: Send + Sync {
    async fn manifest(&self) -> Result<Vec<Head>, String>;
    async fn read(&self, head: &Head) -> Result<Option<Vec<u8>>, String>;
    async fn commit(&self, path: &str, base: u64, data: Option<Vec<u8>>) -> Result<Head, String>;
}

pub fn validate_path(path: &str) -> Result<(), String> {
    files::split_rel_path(path)?;
    if !files::is_note_name(path) && !files::is_asset_name(path) {
        return Err("SYNC_PATH_REJECTED: unsupported file".into());
    }
    // 跨平台名称约束，避免 Windows 与 macOS 对同一路径有不同解释。
    if path
        .chars()
        .any(|c| c.is_control() || "<>\"|?*".contains(c))
        || path.split('/').any(|s| s.ends_with(['.', ' ']))
    {
        return Err("SYNC_PATH_REJECTED: nonportable path".into());
    }
    for part in path.split('/') {
        let name = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if matches!(name.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (name.len() == 4
                && (name.starts_with("COM") || name.starts_with("LPT"))
                && matches!(name.as_bytes()[3], b'1'..=b'9'))
        {
            return Err("SYNC_PATH_REJECTED: reserved filename".into());
        }
    }
    Ok(())
}
pub fn validate_data(path: &str, bytes: &[u8]) -> Result<(), String> {
    let limit = if files::is_note_name(path) {
        files::MAX_NOTE_BYTES as usize
    } else {
        files::MAX_ASSET_BYTES
    };
    if bytes.len() > limit {
        return Err("SYNC_FILE_TOO_LARGE: file exceeds limit".into());
    }
    if files::is_note_name(path) && std::str::from_utf8(bytes).is_err() {
        return Err("SYNC_INVALID_UTF8: note is not UTF-8".into());
    }
    Ok(())
}

/// 完整扫描必须遇错即停，不能把不可读、截断或符号链接误当作删除。
pub fn scan(root: &Path) -> Result<BTreeMap<String, String>, String> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, String>) -> Result<(), String> {
        for item in fs::read_dir(dir).map_err(|_| "SYNC_SCAN_FAILED: directory is unreadable")? {
            let entry = item.map_err(|_| "SYNC_SCAN_FAILED: entry is unreadable")?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "SYNC_PATH_REJECTED: invalid filename")?;
            if name.starts_with('.') {
                continue;
            }
            let kind = entry
                .file_type()
                .map_err(|_| "SYNC_SCAN_FAILED: metadata is unreadable")?;
            if kind.is_symlink() {
                return Err("SYNC_SYMLINK_REJECTED: remove symlinks before syncing".into());
            }
            let path = entry.path();
            let rel = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            if kind.is_dir() {
                files::split_rel_path(&rel)?;
                walk(root, &path, out)?;
            } else if kind.is_file() && (files::is_note_name(&name) || files::is_asset_name(&name))
            {
                validate_path(&rel)?;
                let bytes = read_local(root, &rel)?.ok_or("SYNC_SCAN_FAILED: file disappeared")?;
                out.insert(rel, hash(&bytes));
                if out.len() > 10000 {
                    return Err("SYNC_TOO_MANY_FILES: vault exceeds file limit".into());
                }
            }
        }
        Ok(())
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out)?;
    // 大小写不同的路径不能安全地同步到默认不区分大小写的文件系统。
    let mut folded = BTreeSet::new();
    for path in out.keys() {
        if !folded.insert(path.to_lowercase()) {
            return Err("SYNC_PATH_COLLISION: case-insensitive duplicate".into());
        }
    }
    Ok(out)
}
pub fn read_local(root: &Path, path: &str) -> Result<Option<Vec<u8>>, String> {
    validate_path(path)?;
    // safe_join 允许内部软链接；同步更严格，逐级拒绝软链接（包括断链）。
    let mut target = root.to_path_buf();
    for part in path.split('/') {
        target.push(part);
        match fs::symlink_metadata(&target) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err("SYNC_SYMLINK_REJECTED: symlink path".into())
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("SYNC_READ_FAILED: unreadable path".into()),
        }
    }
    let meta = fs::metadata(&target).map_err(|_| "SYNC_READ_FAILED: metadata")?;
    if !meta.is_file() {
        return Err("SYNC_READ_FAILED: not a regular file".into());
    }
    let limit = if files::is_note_name(path) {
        files::MAX_NOTE_BYTES
    } else {
        files::MAX_ASSET_BYTES as u64
    };
    if meta.len() > limit {
        return Err("SYNC_FILE_TOO_LARGE: local file".into());
    }
    let bytes = fs::read(target).map_err(|_| "SYNC_READ_FAILED: file")?;
    validate_data(path, &bytes)?;
    Ok(Some(bytes))
}

pub fn put_local(root: &Path, path: &str, bytes: &[u8]) -> Result<(), String> {
    validate_path(path)?;
    validate_data(path, bytes)?;
    read_local(root, path)?;
    let target = files::safe_join(root, path)?;
    // 逐层创建，避免先在外部软链接目标创建目录再校验。
    let mut parent = root.to_path_buf();
    let parts: Vec<_> = path.split('/').collect();
    for part in &parts[..parts.len() - 1] {
        parent.push(part);
        if let Ok(meta) = fs::symlink_metadata(&parent) {
            if !meta.is_dir() || meta.file_type().is_symlink() {
                return Err("SYNC_PATH_REJECTED: unsafe parent".into());
            }
        } else {
            fs::create_dir(&parent).map_err(|_| "SYNC_WRITE_FAILED: parent")?;
        }
    }
    files::atomic_write(&target, bytes)
}

/// 冲突副本名由内容摘要确定，重试不会重复产生同一份副本。
pub fn copy_path(path: &str, label: &str, bytes: &[u8]) -> String {
    let (stem, ext) = path.rsplit_once('.').unwrap();
    let (dir, name) = stem.rsplit_once('/').unwrap_or(("", stem));
    let name: String = name.chars().take(40).collect();
    format!(
        "{}{name}.{label}-{}.{}",
        if dir.is_empty() {
            String::new()
        } else {
            format!("{dir}/")
        },
        &hash(bytes)[..16],
        ext
    )
}
pub fn preserve(root: &Path, path: &str, label: &str, bytes: &[u8]) -> Result<String, String> {
    let copy = copy_path(path, label, bytes);
    if let Some(existing) = read_local(root, &copy)? {
        if existing != bytes {
            return Err("SYNC_COPY_COLLISION: existing recovery copy differs".into());
        }
    } else {
        put_local(root, &copy, bytes)?;
    }
    Ok(copy)
}

pub async fn synchronize(
    root: &Path,
    state: &mut State,
    remote: &dyn Remote,
    checkpoint: &(dyn Fn(&State) -> Result<(), String> + Sync),
) -> Result<Report, String> {
    let local = scan(root)?;
    let list = remote.manifest().await?;
    if list.len() > 10000 {
        return Err("SYNC_TOO_MANY_FILES: remote manifest".into());
    }
    let mut cloud = BTreeMap::new();
    for head in list {
        validate_path(&head.path)?;
        if head.rev == 0
            || head
                .hash
                .as_ref()
                .is_some_and(|h| h.len() != 64 || !h.bytes().all(|c| c.is_ascii_hexdigit()))
            || cloud.insert(head.path.clone(), head).is_some()
        {
            return Err("SYNC_INVALID_MANIFEST: duplicate or invalid revision".into());
        }
    }
    for (path, previous) in &state.heads {
        if previous.rev > 0 && cloud.get(path).is_none_or(|head| head.rev < previous.rev) {
            return Err(
                "SYNC_REMOTE_ROLLBACK: cloud history changed; reconnect deliberately".into(),
            );
        }
    }
    let paths: BTreeSet<_> = local
        .keys()
        .chain(cloud.keys())
        .chain(state.heads.keys())
        .cloned()
        .collect();
    let mut folded = BTreeSet::new();
    for path in &paths {
        if !folded.insert(path.to_lowercase()) {
            return Err("SYNC_PATH_COLLISION: case-insensitive duplicate".into());
        }
    }
    let mut report = Report::default();
    for path in paths {
        let head = cloud.get(&path).cloned().unwrap_or(Head {
            path: path.clone(),
            rev: 0,
            hash: None,
        });
        let base = state.heads.get(&path).and_then(|h| h.hash.as_ref());
        let ours = local.get(&path);
        if ours == head.hash.as_ref() {
            if state.heads.get(&path) != Some(&head) {
                state.heads.insert(path, head);
                checkpoint(state)?;
            }
            continue;
        }
        let bytes = read_local(root, &path)?;
        if bytes.as_ref().map(|b| hash(b)).as_ref() != ours {
            return Err("SYNC_LOCAL_CHANGED: retry after editing".into());
        }
        if ours != base && head.hash.as_ref() == base {
            let accepted = remote.commit(&path, head.rev, bytes).await?;
            if accepted.path != path || accepted.hash.as_ref() != ours || accepted.rev == 0 {
                return Err("SYNC_INVALID_RESPONSE: commit mismatch".into());
            }
            state.heads.insert(path, accepted);
            checkpoint(state)?;
            report.uploaded += 1;
        } else {
            let incoming = remote.read(&head).await?;
            if incoming.as_ref().map(|b| hash(b)) != head.hash {
                return Err("SYNC_HASH_MISMATCH: download rejected".into());
            }
            if read_local(root, &path)? != bytes {
                return Err("SYNC_LOCAL_CHANGED: retry after editing".into());
            }
            if ours != base {
                if let Some(ref content) = bytes {
                    preserve(root, &path, "conflict", content)?;
                    report.conflicts += 1;
                }
            }
            if let Some(content) = incoming {
                put_local(root, &path, &content)?;
            } else if bytes.is_some() {
                files::move_to_trash(root, &files::safe_join(root, &path)?)?;
            }
            state.heads.insert(path, head);
            checkpoint(state)?;
            report.downloaded += 1;
        }
    }
    Ok(report)
}
