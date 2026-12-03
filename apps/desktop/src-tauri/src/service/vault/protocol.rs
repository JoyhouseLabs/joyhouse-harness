//! `vault://` 资产协议：向 webview 提供 vault 内图片附件的只读访问。
//!
//! 平台差异：macOS/Linux 上形如 `vault://localhost/<rel>`，Windows 上形如
//! `http://vault.localhost/<rel>`（Tauri 自定义协议约定）。两条路径都取
//! `uri().path()` 作 vault 相对路径（前导 `/` 去除后走 `safe_join` 守卫），
//! 仅放行图片扩展名白名单（svg 因可携带脚本被排除），目录与未知类型一律 404。
//!
//! 若远程 iframe（WKWebView/WebView2 对 http 页面发起的自定义 scheme 请求）
//! 或页面 CSP 阻止此通道，客户端回退到 `vault_read_asset` 的 data URL。

use std::fs;

use tauri::http::{Request, Response};
use tauri::AppHandle;

use super::files;

pub fn handle(app_handle: &AppHandle, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let uri_path = request.uri().path().to_string();
    match serve(app_handle, &uri_path) {
        Ok((mime, bytes)) => Response::builder()
            .status(200)
            .header("Content-Type", mime)
            .header("Cache-Control", "private, max-age=60")
            .body(bytes)
            .unwrap_or_else(|_| empty_response(500)),
        Err(error) => {
            log::debug!("[vault-protocol] rejected {uri_path}: {error}");
            empty_response(404)
        }
    }
}

fn empty_response(status: u16) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .body(Vec::new())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn serve(app_handle: &AppHandle, raw_path: &str) -> Result<(&'static str, Vec<u8>), String> {
    let root = files::vault_root(app_handle)?;
    let rel = percent_decode(raw_path.trim_start_matches('/'))?;
    let target = files::safe_join(&root, &rel)?;
    if !target.is_file() {
        return Err(format!("VAULT_PROTOCOL_NOT_FOUND: {rel}"));
    }
    let name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "VAULT_PROTOCOL_REJECTED: path is not utf-8".to_string())?;
    let mime =
        files::asset_mime(name).ok_or_else(|| format!("VAULT_PROTOCOL_TYPE: {name}"))?;
    let bytes = fs::read(&target).map_err(|e| format!("VAULT_PROTOCOL_READ_FAILED: {e}"))?;
    if bytes.len() > files::MAX_ASSET_BYTES {
        return Err(format!(
            "VAULT_ASSET_TOO_LARGE: asset exceeds {} bytes",
            files::MAX_ASSET_BYTES
        ));
    }
    Ok((mime, bytes))
}

/// 最小百分号解码（路径中的中文/空格会被浏览器编码为 %XX）。
fn percent_decode(input: &str) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = bytes
                .get(index + 1..index + 3)
                .ok_or_else(|| "VAULT_PROTOCOL_REJECTED: truncated escape".to_string())?;
            let hi = hex_value(hex[0])
                .ok_or_else(|| "VAULT_PROTOCOL_REJECTED: bad escape".to_string())?;
            let lo = hex_value(hex[1])
                .ok_or_else(|| "VAULT_PROTOCOL_REJECTED: bad escape".to_string())?;
            out.push(hi * 16 + lo);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "VAULT_PROTOCOL_REJECTED: path is not utf-8".to_string())
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_decode_decodes_escapes_and_utf8() {
        assert_eq!(percent_decode("notes/a%20b.png").unwrap(), "notes/a b.png");
        assert_eq!(percent_decode("%E6%9E%B6%E6%9E%84.png").unwrap(), "架构.png");
        assert_eq!(percent_decode("plain.md").unwrap(), "plain.md");
        assert!(percent_decode("bad%2").is_err());
        assert!(percent_decode("bad%zz").is_err());
    }
}
