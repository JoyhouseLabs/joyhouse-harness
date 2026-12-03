//! Harness 0.2 的进程启动认证：只信任本应用持有进程输出的本机地址。
use reqwest::header::{HeaderMap, HeaderValue, COOKIE, LOCATION, SET_COOKIE};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

#[derive(Default)]
struct LaunchAuth {
    pid: u32,
    port: u16,
    url: Option<String>,
    cookie: Option<String>,
}

impl LaunchAuth {
    fn observe(&mut self, pid: u32, port: u16, line: &str) {
        if self.pid != pid || self.port != port {
            return;
        }
        if let Some(url) = parse_launch_url(line, port) {
            if self.url.as_ref() != Some(&url) {
                self.cookie = None;
            }
            self.url = Some(url);
        }
    }
}

fn state() -> &'static Mutex<LaunchAuth> {
    static STATE: OnceLock<Mutex<LaunchAuth>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(LaunchAuth::default()))
}

/// 每次真实启动建立新的认证代次，旧输出线程不能覆盖新令牌。
pub(super) fn begin(pid: u32, port: u16) {
    *state().lock().unwrap_or_else(|e| e.into_inner()) = LaunchAuth {
        pid,
        port,
        ..Default::default()
    };
}

/// 在进程退出或停止时撤销本机认证缓存。
pub(super) fn clear(pid: u32) {
    let mut auth = state().lock().unwrap_or_else(|e| e.into_inner());
    if auth.pid == pid {
        *auth = LaunchAuth::default();
    }
}

fn parse_launch_url(line: &str, port: u16) -> Option<String> {
    let url = tauri::Url::parse(line.trim().strip_prefix("dsh web: ")?).ok()?;
    let pairs: Vec<_> = url.query_pairs().collect();
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.port() != Some(port)
        || url.path() != "/"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || pairs.len() != 1
        || pairs[0].0 != "token"
        || pairs[0].1.is_empty()
        || pairs[0].1.len() > 256
        || !pairs[0]
            .1
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return None;
    }
    Some(url.into())
}

/// 捕获原始启动行后立即脱敏，日志文件和日志面板均不保留令牌。
pub(super) fn observe_and_redact(pid: u32, port: u16, line: &str) -> String {
    state()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .observe(pid, port, line);
    redact(line)
}

fn redact(line: &str) -> String {
    static TOKEN: OnceLock<regex::Regex> = OnceLock::new();
    TOKEN
        .get_or_init(|| regex::Regex::new(r#"([?&]token=)[^&\s\"<>]+"#).expect("constant regex"))
        .replace_all(line, "${1}[redacted]")
        .into_owned()
}

/// 地址仅存在宿主内存；供嵌入页和用户主动打开浏览器时交换 Cookie。
pub fn launch_url(port: u16) -> Option<String> {
    let pid = super::owned_process_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|p| p.pid)?;
    let auth = state().lock().unwrap_or_else(|e| e.into_inner());
    if auth.pid == pid && auth.port == port {
        auth.url.clone()
    } else {
        None
    }
}

fn session_cookie(headers: &HeaderMap) -> Option<String> {
    let cookies: Vec<_> = headers
        .get_all(SET_COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .filter_map(|h| h.split(';').next())
        .filter(|h| {
            h.starts_with("dsh-auth-")
                && h.split_once('=')
                    .is_some_and(|(_, value)| !value.is_empty())
        })
        .collect();
    if cookies.len() == 1 {
        Some(cookies[0].to_owned())
    } else {
        None
    }
}

/// 仅对当前本机实例进行令牌交换；不跟随重定向，也不继承系统代理。
pub async fn http_client(port: u16, timeout: Duration) -> Result<reqwest::Client, String> {
    let pid = super::owned_process_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .map(|p| p.pid)
        .ok_or("HARNESS_NOT_OWNED")?;
    {
        let auth = state().lock().unwrap_or_else(|e| e.into_inner());
        if auth.pid != pid || auth.port != port {
            return Err("HARNESS_AUTH_NOT_READY".into());
        }
    }
    let launch = launch_url(port);
    if launch.is_none() {
        return Err("HARNESS_AUTH_NOT_READY".into());
    }
    let mut headers = HeaderMap::new();
    if let Some(url) = launch {
        let cached = {
            let auth = state().lock().unwrap_or_else(|e| e.into_inner());
            if auth.url.as_ref() == Some(&url) {
                auth.cookie.clone()
            } else {
                None
            }
        };
        let cookie = match cached {
            Some(cookie) => cookie,
            None => {
                let response = reqwest::Client::builder()
                    .no_proxy()
                    .timeout(timeout)
                    .redirect(reqwest::redirect::Policy::none())
                    .build()
                    .map_err(|_| "HARNESS_AUTH_CLIENT")?
                    .get(&url)
                    .send()
                    .await
                    .map_err(|_| "HARNESS_AUTH_CONNECT")?;
                if response.status() != reqwest::StatusCode::SEE_OTHER
                    || response
                        .headers()
                        .get(LOCATION)
                        .and_then(|v| v.to_str().ok())
                        != Some("./")
                {
                    return Err("HARNESS_AUTH_EXCHANGE: unexpected response".into());
                }
                let cookie = session_cookie(response.headers()).ok_or("HARNESS_AUTH_COOKIE")?;
                if launch_url(port).as_ref() != Some(&url) {
                    return Err("HARNESS_AUTH_STALE".into());
                }
                let mut auth = state().lock().unwrap_or_else(|e| e.into_inner());
                if auth.url.as_ref() != Some(&url) {
                    return Err("HARNESS_AUTH_STALE".into());
                }
                auth.cookie = Some(cookie.clone());
                cookie
            }
        };
        let mut value = HeaderValue::from_str(&cookie).map_err(|_| "HARNESS_AUTH_COOKIE")?;
        value.set_sensitive(true);
        headers.insert(COOKIE, value);
    }
    reqwest::Client::builder()
        .no_proxy()
        .timeout(timeout)
        .default_headers(headers)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "HARNESS_AUTH_CLIENT".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_owned_loopback_ready_url() {
        assert_eq!(
            parse_launch_url("dsh web: http://127.0.0.1:3080/?token=fresh", 3080).as_deref(),
            Some("http://127.0.0.1:3080/?token=fresh")
        );
        for line in [
            "[info] dsh web: http://127.0.0.1:3080/?token=x",
            "dsh web: http://example.com:3080/?token=x",
            "dsh web: http://127.0.0.1:3081/?token=x",
            "dsh web: http://127.0.0.1:3080/api/?token=x",
            "dsh web: http://127.0.0.1:3080/?token=x&token=y",
            "dsh web: http://127.0.0.1:3080/?token=",
            "dsh web: http://user@127.0.0.1:3080/?token=x",
            "dsh web: http://127.0.0.1:3080/?token=x#frag",
        ] {
            assert!(parse_launch_url(line, 3080).is_none(), "{line}");
        }
    }
    #[test]
    fn stale_process_output_cannot_replace_current_auth() {
        let mut auth = LaunchAuth {
            pid: 2,
            port: 3080,
            ..Default::default()
        };
        auth.observe(1, 3080, "dsh web: http://127.0.0.1:3080/?token=old");
        assert!(auth.url.is_none());
        auth.observe(2, 3080, "dsh web: http://127.0.0.1:3080/?token=fresh");
        assert!(auth.url.is_some());
        auth.cookie = Some("cookie".into());
        auth.observe(2, 3080, "dsh web: http://127.0.0.1:3080/?token=next");
        assert!(auth.cookie.is_none());
    }
    #[test]
    fn logs_redact_tokens_and_cookie_exchange_requires_one_session_cookie() {
        assert_eq!(
            redact("dsh web: http://127.0.0.1:3080/?token=secret&x=1"),
            "dsh web: http://127.0.0.1:3080/?token=[redacted]&x=1"
        );
        let mut headers = HeaderMap::new();
        assert!(session_cookie(&headers).is_none());
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("dsh-auth-local=signed; HttpOnly; SameSite=Strict"),
        );
        assert_eq!(
            session_cookie(&headers).as_deref(),
            Some("dsh-auth-local=signed")
        );
        headers.append(
            SET_COOKIE,
            HeaderValue::from_static("dsh-auth-other=second; HttpOnly"),
        );
        assert!(session_cookie(&headers).is_none());
    }
}
