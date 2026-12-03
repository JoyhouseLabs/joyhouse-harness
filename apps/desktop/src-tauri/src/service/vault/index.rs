//! Markdown 笔记解析与链接图构建。
//!
//! 解析 frontmatter（serde_yaml）、`[[wikilink]]`（含 `#标题` 与 `|别名` 变体、
//! `![[嵌入]]`）、行内 `#标签`（支持中文与层级标签）与标题层级，产出：
//! - 每篇笔记的摘要（标题、标签、链接、标题大纲、显式 parent）；
//! - 全局反向链接与「独占引用」子笔记信号（一篇笔记的入链恰好只有另一篇时，
//!   前者视为后者的子笔记）。
//!
//! 索引按 mtime+size 指纹缓存（与仓库 watch 决策一致：不做实时文件监听，
//! 外部编辑通过重新请求索引刷新）。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use regex::Regex;
use serde::Serialize;
use serde_yaml::Value;

use super::files;

/// 一篇笔记解析出的静态事实（不含跨笔记解析结果）。
#[derive(Debug, Clone)]
pub struct NoteFacts {
    pub title: String,
    pub tags: BTreeSet<String>,
    /// 原始 wikilink 目标（已去 `#标题` 与 `|别名`、去首尾空白，保留原大小写）。
    pub links: Vec<String>,
    /// frontmatter 中的显式父笔记（可为 `[[名字]]` 或路径）。
    pub parent_raw: Option<String>,
    pub headings: Vec<NoteHeading>,
}

#[derive(Debug, Clone)]
pub struct NoteHeading {
    pub level: u8,
    pub text: String,
}

static WIKILINK: OnceLock<Regex> = OnceLock::new();
static TAG: OnceLock<Regex> = OnceLock::new();

fn wikilink_regex() -> &'static Regex {
    WIKILINK.get_or_init(|| {
        // `[[目标]]`、`[[目标#标题]]`、`[[目标|别名]]`、`[[目标#标题|别名]]`，
        // 以及 `![[...]]` 嵌入（`!` 不进入捕获组）。目标部分遇 `#`/`|` 停止，
        // 否则贪婪匹配会把 `#标题` 一并吞进目标。
        Regex::new(r"!?\[\[([^\[\]|#]+)(?:#[^\[\]|]*)?(?:\|[^\[\]]*)?\]\]").unwrap()
    })
}

fn tag_regex() -> &'static Regex {
    TAG.get_or_init(|| {
        // 行首或空白后的 `#标签`：首字符为 Unicode 字母/数字/下划线（覆盖中文），
        // 后续允许字母数字、下划线、短横线与 `/`（层级标签）。`# 标题`（# 后带
        // 空白）不匹配；`#标题`（无空白）按标签处理，与 Obsidian 行为一致。
        Regex::new(r"(?:^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)").unwrap()
    })
}

/// 解析一篇笔记。`fallback_title` 通常是文件名主干。
pub fn parse_note(content: &str, fallback_title: &str) -> NoteFacts {
    let (frontmatter, body) = split_frontmatter(content);

    let mut title = String::new();
    let mut tags = BTreeSet::new();
    let mut links = Vec::new();
    let mut parent_raw = None;

    if let Some(Value::Mapping(map)) = frontmatter.as_ref() {
        if let Some(Value::String(s)) = map.get(Value::String("title".into())) {
            if !s.trim().is_empty() {
                title = s.trim().to_string();
            }
        }
        if let Some(tags_value) = map.get(Value::String("tags".into())) {
            collect_frontmatter_tags(tags_value, &mut tags);
        }
        if let Some(Value::String(s)) = map.get(Value::String("parent".into())) {
            let trimmed = s
                .trim()
                .trim_start_matches("[[")
                .trim_end_matches("]]")
                .trim();
            if !trimmed.is_empty() {
                parent_raw = Some(trimmed.to_string());
            }
        }
    }

    let mut headings = Vec::new();
    for line in lines_outside_fences(body) {
        if scan_heading(line, &mut headings, &mut title) {
            continue;
        }
        for capture in tag_regex().captures_iter(line) {
            tags.insert(capture[1].to_string());
        }
        for capture in wikilink_regex().captures_iter(line) {
            let target = capture[1].trim();
            if !target.is_empty() {
                links.push(target.to_string());
            }
        }
    }

    if title.is_empty() {
        title = fallback_title.to_string();
    }

    NoteFacts {
        title,
        tags,
        links,
        parent_raw,
        headings,
    }
}

/// 识别 `^#{1,6}\s+文本` 形态的标题行；`#` 后必须跟空白（否则是标签不是标题）。
/// 首个一级标题在 frontmatter 未给 title 时充当笔记标题。返回是否为标题行。
fn scan_heading(line: &str, headings: &mut Vec<NoteHeading>, title: &mut String) -> bool {
    let trimmed = line.trim_start();
    let Some(rest) = trimmed.strip_prefix('#') else {
        return false;
    };
    let hashes = rest.chars().take_while(|c| *c == '#').count();
    let level = 1 + hashes;
    if !(1..=6).contains(&level) {
        return false;
    }
    // '#' 均为单字节 ASCII，字节偏移安全
    let after = &trimmed[1 + hashes..];
    let text = after.trim();
    if !after.starts_with([' ', '\t']) || text.is_empty() {
        return false;
    }
    if title.is_empty() && level == 1 {
        *title = text.to_string();
    }
    headings.push(NoteHeading {
        level: level as u8,
        text: text.to_string(),
    });
    true
}

/// 拆出 frontmatter：内容以 `---` 行开头时，寻找下一个 `---` 行，中间部分交给
/// serde_yaml；解析失败按无 frontmatter 处理（正文为全文），不阻断索引。
fn split_frontmatter(content: &str) -> (Option<Value>, &str) {
    let Some(body) = content
        .strip_prefix("---\n")
        .or_else(|| content.strip_prefix("---\r\n"))
    else {
        return (None, content);
    };
    let mut offset = 0usize;
    for line in body.split_inclusive('\n') {
        let bare = line.trim_end_matches(['\r', '\n']);
        if bare == "---" {
            let fm_text = &body[..offset];
            let after = &body[offset + line.len()..];
            // 解析失败按无 frontmatter 处理（正文回退全文），不阻断索引
            return match serde_yaml::from_str::<Value>(fm_text) {
                Ok(value) => (Some(value), after),
                Err(_) => (None, content),
            };
        }
        if bare == "..." {
            return (None, content);
        }
        offset += line.len();
    }
    (None, content)
}

fn collect_frontmatter_tags(value: &Value, tags: &mut BTreeSet<String>) {
    match value {
        Value::String(s) => {
            for part in s.split(|c: char| c == ',' || c.is_whitespace()) {
                let part = part.trim();
                if !part.is_empty() {
                    tags.insert(part.to_string());
                }
            }
        }
        Value::Sequence(items) => {
            for item in items {
                if let Value::String(s) = item {
                    let s = s.trim();
                    if !s.is_empty() {
                        tags.insert(s.to_string());
                    }
                }
            }
        }
        _ => {}
    }
}

/// 迭代不在围栏代码块（``` / ~~~）内的行。
fn lines_outside_fences(body: &str) -> impl Iterator<Item = &str> {
    let mut in_fence = false;
    let mut fence_marker = "";
    body.lines().filter(move |line| {
        let trimmed = line.trim_start();
        if in_fence {
            if trimmed.starts_with(fence_marker) {
                in_fence = false;
            }
            false
        } else if let Some(marker) = ["```", "~~~"]
            .into_iter()
            .find(|m| trimmed.starts_with(m))
        {
            in_fence = true;
            fence_marker = marker;
            false
        } else {
            true
        }
    })
}

/// 链接目标（已按 vault 内文件解析）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultLink {
    /// 解析成功时为笔记的 vault 相对路径；未解析时为原始目标名。
    pub target: String,
    pub resolved: bool,
}

/// 标题大纲条目（`slug` 用于预览内锚点跳转）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultHeadingInfo {
    pub level: u8,
    pub text: String,
    pub slug: String,
}

/// 单篇笔记在索引中的完整视图（含反向链接与子笔记）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultNoteInfo {
    pub path: String,
    pub title: String,
    pub tags: Vec<String>,
    pub links: Vec<VaultLink>,
    pub backlinks: Vec<String>,
    pub children: Vec<String>,
    pub headings: Vec<VaultHeadingInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<VaultLink>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultTagCount {
    pub tag: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultIndex {
    pub notes: Vec<VaultNoteInfo>,
    pub tags: Vec<VaultTagCount>,
}

/// 索引缓存：root 变化整体失效；单笔记按 (mtime, size) 指纹复用解析结果。
struct IndexCache {
    root: PathBuf,
    facts: HashMap<String, NoteFacts>,
    prints: HashMap<String, (u64, u64)>,
}

static INDEX_CACHE: OnceLock<Mutex<Option<IndexCache>>> = OnceLock::new();

/// 构建（或复用缓存的）vault 索引并解析出跨笔记视图。
pub fn build_index(root: &Path) -> Result<VaultIndex, String> {
    let entries: Vec<files::WalkedEntry> = files::walk_vault(root)?
        .into_iter()
        .filter(|e| !e.is_dir && files::is_note_name(&e.name))
        .collect();

    let mut cache = INDEX_CACHE
        .get_or_init(|| Mutex::new(None))
        .lock()
        .map_err(|_| "VAULT_INDEX_STATE: index cache lock is poisoned".to_string())?;

    let mut facts = match cache.as_mut() {
        Some(existing) if existing.root == root => {
            let mut facts = std::mem::take(&mut existing.facts);
            let previous_prints = existing.prints.clone();
            facts.retain(|rel, _| {
                entries.iter().any(|e| {
                    &e.path == rel
                        && previous_prints
                            .get(rel)
                            .map(|p| *p == (e.modified_ms, e.size))
                            .unwrap_or(false)
                })
            });
            facts
        }
        _ => HashMap::new(),
    };

    let mut prints = HashMap::new();
    for entry in &entries {
        prints.insert(entry.path.clone(), (entry.modified_ms, entry.size));
        if facts.contains_key(&entry.path) || entry.size > files::MAX_NOTE_BYTES {
            continue;
        }
        let path = root.join(rel_to_os(&entry.path));
        let Ok(content) = fs::read_to_string(path) else {
            continue;
        };
        let stem = entry.name.strip_suffix(".md").unwrap_or(&entry.name);
        facts.insert(entry.path.clone(), parse_note(&content, stem));
    }

    let index = resolve_index(&facts);
    *cache = Some(IndexCache {
        root: root.to_path_buf(),
        facts,
        prints,
    });
    Ok(index)
}

/// 相对路径转操作系统路径（API 层统一 `/`，Windows 落盘时转换）。
pub fn rel_to_os(rel: &str) -> PathBuf {
    let mut path = PathBuf::new();
    for part in rel.split('/') {
        path.push(part);
    }
    path
}

type StemIndex = (BTreeMap<String, String>, BTreeMap<String, Vec<String>>);

/// 解析链接目标：先按相对路径精确匹配（可含或省略 `.md`），再按文件主干匹配
/// （多命中取最短路径，与 Obsidian 的最短唯一名解析近似），最后大小写不敏感
/// 唯一匹配；均失败则保持未解析。
fn resolve_target(target: &str, index: &StemIndex) -> Option<String> {
    let (by_rel, by_stem) = index;
    // 根目录的完整文件名也应先按路径解析。
    if let Some(rel) = by_rel.get(target) {
        return Some(rel.clone());
    }
    if target.contains('/') {
        for candidate in [target.to_string(), format!("{target}.md")] {
            if let Some(rel) = by_rel.get(&candidate) {
                return Some(rel.clone());
            }
        }
        return None;
    }
    if let Some(matches) = by_stem.get(target) {
        if !matches.is_empty() {
            return Some(matches[0].clone());
        }
    }
    let lower = target.to_lowercase();
    let case_matches: Vec<&String> = by_stem
        .keys()
        .filter(|stem| stem.to_lowercase() == lower)
        .filter_map(|stem| by_stem.get(stem))
        .flat_map(|matches| matches.iter())
        .collect();
    if case_matches.len() == 1 {
        return Some(case_matches[0].clone());
    }
    None
}

fn resolve_index(facts: &HashMap<String, NoteFacts>) -> VaultIndex {
    // rel 原样与去 .md 两个键都指向自身；stem → 候选按路径长度升序
    let mut by_rel: BTreeMap<String, String> = BTreeMap::new();
    let mut by_stem: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for rel in facts.keys() {
        by_rel.insert(rel.clone(), rel.clone());
        // 顶层文件（无 `/`）的文件名就是最后一段
        let name = rel.rsplit_once('/').map(|(_, name)| name).unwrap_or(rel);
        if let Some(stem) = name.strip_suffix(".md") {
            by_stem.entry(stem.to_string()).or_default().push(rel.clone());
        }
    }
    for matches in by_stem.values_mut() {
        matches.sort_by_key(|rel| rel.len());
    }
    let stem_index = (by_rel, by_stem);

    // 每篇笔记的出链（去重保序）与入链集合
    let mut outgoing: HashMap<String, Vec<VaultLink>> = HashMap::new();
    let mut incoming: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (rel, note) in facts {
        let mut seen = BTreeSet::new();
        let mut resolved_links = Vec::new();
        for target in &note.links {
            if target == rel || !seen.insert(target.clone()) {
                continue;
            }
            match resolve_target(target, &stem_index) {
                Some(hit) => {
                    resolved_links.push(VaultLink {
                        target: hit.clone(),
                        resolved: true,
                    });
                    incoming.entry(hit).or_default().insert(rel.clone());
                }
                None => resolved_links.push(VaultLink {
                    target: target.clone(),
                    resolved: false,
                }),
            }
        }
        outgoing.insert(rel.clone(), resolved_links);
    }

    let mut tag_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut notes = Vec::new();
    for (rel, note) in facts {
        for tag in &note.tags {
            *tag_counts.entry(tag.clone()).or_insert(0) += 1;
        }
        let backlinks: Vec<String> = incoming
            .get(rel)
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .collect();
        // 父子关系由显式 parent 决定，普通引用只影响链接与反向链接。
        let children: Vec<String> = facts
            .iter()
            .filter(|(child, facts)| child.as_str() != rel && facts.parent_raw.as_ref()
                .and_then(|raw| resolve_target(raw, &stem_index)).as_deref() == Some(rel.as_str()))
            .map(|(child, _)| child.clone())
            .collect::<BTreeSet<_>>()
            .into_iter().collect();
        let parent = note
            .parent_raw
            .as_ref()
            .and_then(|raw| resolve_target(raw, &stem_index))
            .map(|target| VaultLink {
                target,
                resolved: true,
            });
        notes.push(VaultNoteInfo {
            path: rel.clone(),
            title: note.title.clone(),
            tags: note.tags.iter().cloned().collect(),
            links: outgoing.remove(rel).unwrap_or_default(),
            backlinks,
            children,
            headings: note
                .headings
                .iter()
                .map(|h| VaultHeadingInfo {
                    level: h.level,
                    text: h.text.clone(),
                    slug: heading_slug(&h.text),
                })
                .collect(),
            parent,
        });
    }
    notes.sort_by(|a, b| a.path.cmp(&b.path));

    VaultIndex {
        notes,
        tags: tag_counts
            .into_iter()
            .map(|(tag, count)| VaultTagCount { tag, count })
            .collect(),
    }
}

/// 标题 slug：小写、空白与标点折叠为 `-`，保留 Unicode 字母数字（中文可用作锚点）。
fn heading_slug(text: &str) -> String {
    let mut slug = String::new();
    let mut pending_dash = false;
    for ch in text.chars() {
        if ch.is_alphanumeric() {
            if pending_dash && !slug.is_empty() {
                slug.push('-');
            }
            pending_dash = false;
            slug.extend(ch.to_lowercase());
        } else if !slug.is_empty() {
            pending_dash = true;
        }
    }
    slug
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_note_extracts_frontmatter_links_tags_headings() {
        let content = "\
---
title: 项目 A
tags: [工作, 项目/A]
parent: \"[[2026 Q3]]\"
---

# 项目 A

参见 [[需求梳理]] 和 [[Redis 调研#连接数|缓存笔记]]！[[未解析]] 也保留。

#工作 流水标签 #灵感

## 背景

```md
[[代码块里的链接]] 不算 #标签
```

![[attachments/架构.png]] 嵌入也算链接。
";
        let facts = parse_note(content, "fallback");
        assert_eq!(facts.title, "项目 A");
        assert!(facts.tags.contains("工作"));
        assert!(facts.tags.contains("项目/A"));
        assert!(facts.tags.contains("灵感"));
        assert!(!facts.tags.contains("标签"));
        assert_eq!(facts.parent_raw.as_deref(), Some("2026 Q3"));
        assert_eq!(
            facts.links,
            vec!["需求梳理", "Redis 调研", "未解析", "attachments/架构.png"]
        );
        let levels: Vec<u8> = facts.headings.iter().map(|h| h.level).collect();
        assert_eq!(levels, vec![1, 2]);
    }

    #[test]
    fn heading_requires_space_and_tag_requires_none() {
        // `#标题` 是标签不是标题；`# 标题` 是标题不是标签
        let facts = parse_note("#标签行\n\n# 真标题\n", "stem");
        assert!(facts.headings.iter().all(|h| h.text == "真标题"));
        assert!(facts.tags.contains("标签行"));
        // `#######` 超过六级不是标题
        let facts2 = parse_note("####### x\n", "stem");
        assert!(facts2.headings.is_empty());
        assert_eq!(facts2.title, "stem");
    }

    #[test]
    fn parse_note_title_falls_back_to_h1_then_stem() {
        let with_h1 = parse_note("# 唯一标题\n\n正文", "stem");
        assert_eq!(with_h1.title, "唯一标题");
        let without = parse_note("只有正文", "stem");
        assert_eq!(without.title, "stem");
    }

    #[test]
    fn split_frontmatter_tolerates_missing_or_broken() {
        let (none, body) = split_frontmatter("正文没有 frontmatter");
        assert!(none.is_none());
        assert_eq!(body, "正文没有 frontmatter");
        let (broken, body) = split_frontmatter("---\nfoo: bar: baz\n---\n正文");
        assert!(broken.is_none());
        assert_eq!(body, "---\nfoo: bar: baz\n---\n正文");
        let (ok, body) = split_frontmatter("---\ntitle: T\n---\n正文");
        assert!(ok.is_some());
        assert_eq!(body.trim(), "正文");
    }

    #[test]
    fn heading_slug_folds_punctuation() {
        assert_eq!(heading_slug("背景 / 目标!"), "背景-目标");
        assert_eq!(heading_slug("Q3 Review"), "q3-review");
    }

    #[test]
    fn resolve_index_builds_backlinks_and_children() {
        let mut facts = HashMap::new();
        facts.insert("项目.md".to_string(), parse_note("链接 [[子笔记]] 与 [[计划]]", "项目"));
        facts.insert("子笔记.md".to_string(), parse_note("被两篇引用", "子笔记"));
        facts.insert("旁观者.md".to_string(), parse_note("也链接 [[子笔记]]", "旁观者"));
        facts.insert("计划.md".to_string(), parse_note("---\nparent: 项目.md\n---\n项目的子笔记", "计划"));
        facts.insert("孤立.md".to_string(), parse_note("链接 [[不存在]]", "孤立"));
        let index = resolve_index(&facts);
        let get = |path: &str| index.notes.iter().find(|n| n.path == path).unwrap();

        // 子笔记被两篇引用：反链 2 条，不构成任何人的独占子笔记
        let child = get("子笔记.md");
        assert_eq!(child.backlinks.len(), 2);

        // 明确设置 parent，普通链接不会建立父子关系
        let project = get("项目.md");
        assert_eq!(project.children, vec!["计划.md".to_string()]);
        assert_eq!(get("计划.md").backlinks, vec!["项目.md".to_string()]);

        // 未解析链接保留原文并标记未解析
        let orphan = get("孤立.md");
        assert_eq!(orphan.links.len(), 1);
        assert!(!orphan.links[0].resolved);
    }

    #[test]
    fn resolve_target_prefers_shortest_unique_stem() {
        let mut by_rel = BTreeMap::new();
        by_rel.insert("notes/a/目标.md".to_string(), "notes/a/目标.md".to_string());
        by_rel.insert("notes/目标.md".to_string(), "notes/目标.md".to_string());
        let mut by_stem: BTreeMap<String, Vec<String>> = BTreeMap::new();
        by_stem.insert(
            "目标".to_string(),
            vec!["notes/目标.md".to_string(), "notes/a/目标.md".to_string()],
        );
        let index = (by_rel, by_stem);
        assert_eq!(
            resolve_target("目标", &index),
            Some("notes/目标.md".to_string())
        );
        assert_eq!(
            resolve_target("notes/a/目标", &index),
            Some("notes/a/目标.md".to_string())
        );
        assert_eq!(resolve_target("不存在", &index), None);
    }

    #[test]
    fn build_index_indexes_markdown_and_skips_attachments() {
        let base = std::env::temp_dir().join(format!("joyhouse-vault-idx-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("notes")).unwrap();
        fs::write(base.join("notes").join("a.md"), "# A\n\n链接 [[b]]\n").unwrap();
        fs::write(base.join("notes").join("b.md"), "# B\n").unwrap();
        fs::write(base.join("notes").join("c.png"), "png").unwrap();
        let index = build_index(&base).unwrap();
        assert_eq!(index.notes.len(), 2);
        let a = index.notes.iter().find(|n| n.path == "notes/a.md").unwrap();
        assert_eq!(a.title, "A");
        assert_eq!(a.links[0].target, "notes/b.md");
        assert!(a.children.is_empty());
        // 缓存命中路径：再次构建结果一致
        let again = build_index(&base).unwrap();
        assert_eq!(again.notes.len(), 2);
        let _ = fs::remove_dir_all(&base);
    }
}
