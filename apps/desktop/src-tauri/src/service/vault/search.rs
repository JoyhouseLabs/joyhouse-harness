//! 文件名 + 正文子串搜索（大小写不敏感）。
//!
//! P0 用线性扫描：知识库规模（数百到数千篇、单篇 ≤2MB）下足够快；结果上限
//! 200 条、单篇正文命中 5 条，避免大命中集拖垮 UI。

use std::fs;
use std::path::Path;

use serde::Serialize;

use super::files;
use super::index::rel_to_os;

const MAX_QUERY_LEN: usize = 256;
const MAX_HITS: usize = 200;
const MAX_HITS_PER_FILE: usize = 5;
const SNIPPET_RADIUS: usize = 40;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultSearchHit {
    pub path: String,
    /// `name` = 文件名命中；`content` = 正文行命中
    pub kind: String,
    pub line: usize,
    pub snippet: String,
}

pub fn search(root: &Path, query: &str) -> Result<Vec<VaultSearchHit>, String> {
    let needle = query.trim();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    if needle.len() > MAX_QUERY_LEN {
        return Err("VAULT_QUERY_TOO_LONG: query exceeds 256 bytes".to_string());
    }
    let needle_chars: Vec<char> = needle.chars().flat_map(|c| c.to_lowercase()).collect();

    let mut hits = Vec::new();
    'outer: for entry in files::walk_vault(root)? {
        if entry.is_dir || !files::is_note_name(&entry.name) {
            continue;
        }
        if entry
            .name
            .to_lowercase()
            .contains(&needle.to_lowercase())
        {
            hits.push(VaultSearchHit {
                path: entry.path.clone(),
                kind: "name".to_string(),
                line: 0,
                snippet: entry.name.clone(),
            });
            if hits.len() >= MAX_HITS {
                break;
            }
            continue;
        }
        if entry.size > files::MAX_NOTE_BYTES {
            continue;
        }
        let Ok(content) = fs::read_to_string(root.join(rel_to_os(&entry.path))) else {
            continue;
        };
        let mut file_hits = 0usize;
        for (index, line) in content.lines().enumerate() {
            for char_pos in find_case_insensitive(line, &needle_chars) {
                hits.push(VaultSearchHit {
                    path: entry.path.clone(),
                    kind: "content".to_string(),
                    line: index + 1,
                    snippet: make_snippet(line, char_pos, needle_chars.len()),
                });
                file_hits += 1;
                if hits.len() >= MAX_HITS {
                    break 'outer;
                }
                if file_hits >= MAX_HITS_PER_FILE {
                    break;
                }
            }
            if file_hits >= MAX_HITS_PER_FILE {
                break;
            }
        }
    }
    Ok(hits)
}

/// 在行内做字符级大小写不敏感子串搜索，返回命中起点的字符偏移。
/// 逐字符 lowercase（Unicode 折叠到首个映射字符）规避字节偏移在原文与
/// 小写副本之间漂移的问题。
fn find_case_insensitive(line: &str, needle: &[char]) -> Vec<usize> {
    let hay: Vec<char> = line.chars().flat_map(|c| c.to_lowercase()).collect();
    if needle.is_empty() || hay.len() < needle.len() {
        return Vec::new();
    }
    let mut positions = Vec::new();
    let mut from = 0usize;
    while from + needle.len() <= hay.len() {
        if hay[from..from + needle.len()] == *needle {
            positions.push(from);
            from += needle.len();
        } else {
            from += 1;
        }
    }
    positions
}

fn make_snippet(line: &str, char_pos: usize, needle_len: usize) -> String {
    let chars: Vec<char> = line.chars().collect();
    // char_pos 是小写副本上的字符偏移；原文与小写副本仅在多字符折叠处
    // （如 ß→ss）可能有细微长度差，截断到安全范围即可。
    let start = char_pos.saturating_sub(SNIPPET_RADIUS).min(chars.len());
    let end = (char_pos + needle_len + SNIPPET_RADIUS).min(chars.len()).max(start);
    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    snippet.extend(chars[start..end].iter());
    if end < chars.len() {
        snippet.push('…');
    }
    snippet
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_finds_name_and_content_case_insensitively() {
        let base = std::env::temp_dir().join(format!("joyhouse-vault-search-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("notes")).unwrap();
        fs::write(base.join("notes").join("Redis 调研.md"), "# Redis\n\n连接数 TIMEOUT 设置\n").unwrap();
        fs::write(base.join("notes").join("其他.md"), "无关内容\n").unwrap();

        let by_name = search(&base, "redis").unwrap();
        assert_eq!(by_name.len(), 1);
        assert_eq!(by_name[0].kind, "name");
        assert_eq!(by_name[0].path, "notes/Redis 调研.md");

        let by_content = search(&base, "timeout").unwrap();
        assert_eq!(by_content.len(), 1);
        assert_eq!(by_content[0].kind, "content");
        assert_eq!(by_content[0].line, 3);
        assert!(by_content[0].snippet.contains("TIMEOUT"));

        assert!(search(&base, "").unwrap().is_empty());
        assert!(search(&base, "不存在的内容").unwrap().is_empty());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn find_case_insensitive_handles_multibyte_offsets() {
        let positions = find_case_insensitive("中文ABC中文abc尾", &['a', 'b', 'c']);
        assert_eq!(positions, vec![2, 7]);
        let multiple = find_case_insensitive("ab AB ab", &['a', 'b']);
        assert_eq!(multiple, vec![0, 3, 6]);
    }

    #[test]
    fn make_snippet_truncates_with_ellipsis() {
        let long = "头".repeat(120) + "目标" + &"尾".repeat(120);
        let snippet = make_snippet(&long, 120, 2);
        assert!(snippet.starts_with('…'));
        assert!(snippet.ends_with('…'));
        assert!(snippet.contains("目标"));
    }
}
