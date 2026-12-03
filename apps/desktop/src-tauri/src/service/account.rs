//! Joyhouse 产品账号；凭据只存宿主私有目录，iframe 仅接收公开状态。
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
const ORIGIN: &str = "https://app.joyhouse.chat";
static GATE: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
#[derive(Serialize, Deserialize)]
struct Credential {
    id: String,
    token: String,
    code: String,
}
fn storage(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE")?
        .join(if cfg!(debug_assertions) {
            "account.dev"
        } else {
            "account"
        });
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("JOYHOUSE_ACCOUNT_STORAGE".into());
    }
    fs::create_dir_all(&dir).map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))
            .map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE")?;
    }
    Ok(dir.join("credential.json"))
}
fn read(path: &Path) -> Result<Option<Credential>, String> {
    if fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("JOYHOUSE_ACCOUNT_STORAGE".into());
    }
    match fs::read(path) {
        Ok(v) => serde_json::from_slice(&v)
            .map(Some)
            .map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("JOYHOUSE_ACCOUNT_STORAGE".into()),
    }
}
fn save(path: &Path, value: &Credential) -> Result<(), String> {
    let suffix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE")?
        .as_nanos();
    let temp = path.with_extension(format!("{suffix}.new"));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&temp)
        .map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE")?;
    let result = (|| {
        file.write_all(&serde_json::to_vec(value).map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE")?)
            .map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE")?;
        file.sync_all().map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE")?;
        fs::rename(&temp, path).map_err(|_| "JOYHOUSE_ACCOUNT_STORAGE")?;
        Ok::<_, String>(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}
fn clear(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("JOYHOUSE_ACCOUNT_STORAGE".into()),
    }
}
fn valid(c: &Credential) -> bool {
    c.id.len() == 36
        && c.id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
        && c.token.len() == 43
        && c.token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        && c.code.len() == 8
        && c.code.bytes().all(|b| b.is_ascii_hexdigit())
}
async fn request(path: &str, token: Option<&str>, body: Option<Value>) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "JOYHOUSE_ACCOUNT_NETWORK")?;
    let mut request = if body.is_some() {
        client.post(format!("{ORIGIN}{path}"))
    } else {
        client.get(format!("{ORIGIN}{path}"))
    };
    if let Some(token) = token {
        request = request.bearer_auth(token)
    }
    if let Some(body) = body {
        request = request.json(&body)
    }
    let mut response = request
        .send()
        .await
        .map_err(|_| "JOYHOUSE_ACCOUNT_NETWORK")?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("JOYHOUSE_ACCOUNT_EXPIRED".into());
    }
    if !response.status().is_success() {
        return Err("JOYHOUSE_ACCOUNT_UNAVAILABLE".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "JOYHOUSE_ACCOUNT_NETWORK")?
    {
        if bytes.len() + chunk.len() > 16384 {
            return Err("JOYHOUSE_ACCOUNT_RESPONSE".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "JOYHOUSE_ACCOUNT_RESPONSE".into())
}
fn open(app: &AppHandle, path: &str) -> Result<(), String> {
    app.opener()
        .open_url(format!("{ORIGIN}{path}"), None::<&str>)
        .map_err(|_| "JOYHOUSE_ACCOUNT_BROWSER".into())
}
fn public_status(value: Value, credential: &Credential) -> Result<Value, String> {
    match value["phase"].as_str() {
        Some("pending") => Ok(json!({"phase":"pending","code":credential.code})),
        Some("active") => {
            let name = value["account"]["displayName"]
                .as_str()
                .filter(|s| s.len() <= 240)
                .ok_or("JOYHOUSE_ACCOUNT_RESPONSE")?;
            Ok(json!({"phase":"active","displayName":name}))
        }
        _ => Err("JOYHOUSE_ACCOUNT_RESPONSE".into()),
    }
}
/// 只接受固定操作，不接受浏览器传入远程 URL、token 或设备身份。
pub async fn call(app: &AppHandle, method: &str) -> Result<Value, String> {
    let _guard = GATE
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await;
    let edition = if crate::config::ENTERPRISE {
        "work"
    } else {
        "life"
    };
    if method == "feedback" {
        open(app, &format!("/feedback?product={edition}"))?;
        return Ok(json!({"opened":true}));
    }
    if method == "account" {
        open(app, "/account")?;
        return Ok(json!({"opened":true}));
    }
    if !["status", "start", "reopen", "logout"].contains(&method) {
        return Err("JOYHOUSE_ACCOUNT_METHOD".into());
    }
    let path = storage(app)?;
    let mut credential = read(&path)?;
    if credential.as_ref().is_some_and(|c| !valid(c)) {
        return Err("JOYHOUSE_ACCOUNT_STORAGE".into());
    }
    if method == "logout" {
        if let Some(c) = credential {
            match request("/api/desktop/revoke", Some(&c.token), Some(json!({}))).await {
                Ok(_) => {}
                Err(e) if e == "JOYHOUSE_ACCOUNT_EXPIRED" => {}
                Err(e) => return Err(e),
            }
        }
        clear(&path)?;
        return Ok(json!({"phase":"signed-out"}));
    }
    if method == "start" && credential.is_none() {
        let value = request("/api/desktop/start", None, Some(json!({"product":edition}))).await?;
        let new: Credential =
            serde_json::from_value(value).map_err(|_| "JOYHOUSE_ACCOUNT_RESPONSE")?;
        if !valid(&new) {
            return Err("JOYHOUSE_ACCOUNT_RESPONSE".into());
        }
        save(&path, &new)?;
        credential = Some(new);
    }
    let Some(c) = credential else {
        return Ok(json!({"phase":"signed-out"}));
    };
    let status = match request("/api/desktop/status", Some(&c.token), None).await {
        Ok(value) => public_status(value, &c)?,
        Err(e) if e == "JOYHOUSE_ACCOUNT_EXPIRED" => {
            clear(&path)?;
            return Ok(json!({"phase":"signed-out"}));
        }
        Err(e) => return Err(e),
    };
    if (method == "start" || method == "reopen") && status["phase"] == "pending" {
        open(app, &format!("/desktop/connect?id={}", c.id))?;
    }
    Ok(status)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn public_state_never_contains_credential() {
        let c = Credential {
            id: "a".repeat(36),
            token: "t".repeat(43),
            code: "ABCDEF12".into(),
        };
        assert!(valid(&c));
        let state = public_status(
            json!({"phase":"active","account":{"displayName":"Tester"},"token":"secret"}),
            &c,
        )
        .unwrap();
        assert_eq!(state, json!({"phase":"active","displayName":"Tester"}));
        assert!(public_status(json!({"phase":"unexpected"}), &c).is_err());
    }
    #[test]
    fn invalid_credentials_reject_url_injection() {
        let mut c = Credential {
            id: "../?x=1".into(),
            token: "t".repeat(43),
            code: "ABCDEF12".into(),
        };
        assert!(!valid(&c));
        c.id = "a".repeat(36);
        c.token = "bearer\r\ninjected".into();
        assert!(!valid(&c));
    }
}
