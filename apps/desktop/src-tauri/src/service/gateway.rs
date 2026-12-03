//! JoyHouse 付费控制面与模型网关激活。
//!
//! 浏览器只接收公开状态；checkout 创建、支付页打开、权益轮询以及网关 token
//! 写入全部留在桌面宿主。token 仅在控制面响应与发往本机 DSH 凭证 API 的请求体
//! 中短暂存在，不进入日志、前端消息或桌面设置文件。

use crate::config;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

const CHECKOUT_SEGMENTS: [&str; 3] = ["v1", "desktop", "checkouts"];
const CONTROL_PLANE_TIMEOUT: Duration = Duration::from_secs(15);
const DSH_API_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_GATEWAY_TOKEN_BYTES: usize = 8192;
static PENDING_CHECKOUT: OnceLock<Mutex<Option<PendingCheckout>>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum GatewayPhase {
    ConfigurationRequired,
    NeedsCheckout,
    Pending,
    Active,
}

/// 可安全发送给 iframe 的公开网关状态。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GatewayStatus {
    pub phase: GatewayPhase,
    pub provider: String,
    pub display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CheckoutRequest<'a> {
    contract_version: u32,
    product: &'static str,
    app_version: String,
    provider: &'a str,
    models: Vec<&'a str>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckoutCreated {
    checkout_id: String,
    checkout_url: String,
    poll_token: String,
}

#[derive(Clone)]
struct PendingCheckout {
    id: String,
    poll_token: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckoutAccount {
    display_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckoutEntitlement {
    plan: String,
    expires_at: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckoutState {
    status: String,
    gateway_token: Option<String>,
    account: Option<CheckoutAccount>,
    entitlement: Option<CheckoutEntitlement>,
}

fn rpc_id(method: &str) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("joyhouse-{method}-{}-{now}", std::process::id())
}

fn pending_checkout() -> Result<Option<PendingCheckout>, String> {
    PENDING_CHECKOUT
        .get_or_init(|| Mutex::new(None))
        .lock()
        .map(|pending| pending.clone())
        .map_err(|_| "JOYHOUSE_CHECKOUT_STATE: pending checkout lock is poisoned".to_string())
}

fn replace_pending_checkout(value: Option<PendingCheckout>) -> Result<(), String> {
    let mut pending = PENDING_CHECKOUT
        .get_or_init(|| Mutex::new(None))
        .lock()
        .map_err(|_| "JOYHOUSE_CHECKOUT_STATE: pending checkout lock is poisoned".to_string())?;
    *pending = value;
    Ok(())
}

fn control_plane_endpoint(base: &str, checkout_id: Option<&str>) -> Result<Url, String> {
    let mut url = Url::parse(base)
        .map_err(|_| "JOYHOUSE_CONTROL_PLANE_URL: invalid control-plane URL".to_string())?;
    {
        let mut segments = url.path_segments_mut().map_err(|_| {
            "JOYHOUSE_CONTROL_PLANE_URL: control-plane URL cannot be a base".to_string()
        })?;
        segments.pop_if_empty();
        segments.extend(CHECKOUT_SEGMENTS);
        if let Some(id) = checkout_id {
            segments.push(id);
        }
    }
    Ok(url)
}

fn validate_checkout_created(value: CheckoutCreated) -> Result<CheckoutCreated, String> {
    if value.checkout_id.trim().is_empty() || value.checkout_id.len() > 256 {
        return Err("JOYHOUSE_CHECKOUT_RESPONSE: invalid checkout id".to_string());
    }
    if value.poll_token.trim().is_empty() || value.poll_token.len() > 4096 {
        return Err("JOYHOUSE_CHECKOUT_RESPONSE: invalid checkout poll token".to_string());
    }
    let url = Url::parse(&value.checkout_url)
        .map_err(|_| "JOYHOUSE_CHECKOUT_RESPONSE: invalid checkout URL".to_string())?;
    let loopback_http = url.scheme() == "http"
        && url.host_str().is_some_and(|host| {
            host == "127.0.0.1" || host == "localhost" || host == "[::1]" || host == "::1"
        });
    if url.scheme() != "https" && !loopback_http {
        return Err("JOYHOUSE_CHECKOUT_RESPONSE: checkout URL must use HTTPS".to_string());
    }
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {
        return Err(
            "JOYHOUSE_CHECKOUT_RESPONSE: checkout URL contains unsupported credentials".to_string(),
        );
    }
    Ok(value)
}

fn public_status(
    gateway: &config::ProductGateway,
    phase: GatewayPhase,
    setting: &config::Setting,
) -> GatewayStatus {
    GatewayStatus {
        phase,
        provider: gateway.provider.clone(),
        display_name: gateway.display_name.clone(),
        account_label: setting.joyhouse_account_label.clone(),
        plan: setting.joyhouse_plan.clone(),
        expires_at: setting.joyhouse_entitlement_expires_at.clone(),
    }
}

fn configured_gateway(app_handle: &AppHandle) -> Result<config::ProductGateway, String> {
    let gateway = config::resolved_product_gateway(app_handle)?;
    if gateway.gateway_base_url.is_none() || gateway.control_plane_url.is_none() {
        return Err(
            "JOYHOUSE_GATEWAY_NOT_CONFIGURED: gateway and control-plane URLs are required"
                .to_string(),
        );
    }
    Ok(gateway)
}

/// Harness 0.2 使用 namespace/method 和具名 args 外壳。
fn dsh_rpc_body(id: &str, method: &str, payload: Value) -> Value {
    json!({ "type": "client-request", "rpcId": id, "method": method, "payload": { "args": payload } })
}

fn credential_present(value: &Value, reference: &str) -> bool {
    value.get(reference).and_then(|credential| credential.get("configured"))
        .and_then(Value::as_bool).unwrap_or(false)
}

async fn call_dsh_api(
    app_handle: &AppHandle,
    method: &str,
    payload: Value,
) -> Result<Value, String> {
    let port = config::get_store_dat_setting(app_handle).port;
    // 凭证写入必须等当前进程的认证通道就绪，不能退回匿名本机请求。
    crate::service::workflow::auth::launch_url(port).ok_or("HARNESS_AUTH_NOT_READY")?;
    let id = rpc_id(method);
    let body = dsh_rpc_body(&id, method, payload);
    let client = crate::service::workflow::auth::http_client(port, DSH_API_TIMEOUT).await?;
    let response = client
        .post(format!("http://127.0.0.1:{port}/api/{method}"))
        .json(&body)
        .send()
        .await
        .map_err(|_| "JOYHOUSE_DSH_API: local Harness service is unavailable".to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "JOYHOUSE_DSH_API: local Harness returned HTTP {}",
            response.status().as_u16()
        ));
    }
    let envelope: Value = response
        .json()
        .await
        .map_err(|_| "JOYHOUSE_DSH_API: malformed local Harness response".to_string())?;
    if envelope.get("rpcId").and_then(Value::as_str) != Some(id.as_str()) {
        return Err("JOYHOUSE_DSH_API: mismatched local Harness response".to_string());
    }
    let result = envelope
        .get("result")
        .and_then(Value::as_object)
        .ok_or_else(|| "JOYHOUSE_DSH_API: missing local Harness result".to_string())?;
    if result.get("ok").and_then(Value::as_bool) != Some(true) {
        let message = result
            .get("error")
            .and_then(|error| error.get("message"))
            .and_then(Value::as_str)
            .unwrap_or("local Harness rejected the request");
        return Err(format!("JOYHOUSE_DSH_API: {message}"));
    }
    Ok(result.get("value").cloned().unwrap_or_else(|| json!({})))
}

async fn credential_configured(app_handle: &AppHandle, reference: &str) -> Result<bool, String> {
    let value = call_dsh_api(
        app_handle,
        "credentials/describe",
        json!({ "refs": [reference] }),
    )
    .await?;
    Ok(credential_present(&value, reference))
}

async fn store_gateway_token(
    app_handle: &AppHandle,
    reference: &str,
    token: &str,
) -> Result<(), String> {
    if token.trim().is_empty() || token.len() > MAX_GATEWAY_TOKEN_BYTES {
        return Err("JOYHOUSE_ACTIVATION_RESPONSE: gateway token has an invalid size".to_string());
    }
    call_dsh_api(
        app_handle,
        "credentials/set",
        json!({ "ref": reference, "value": token }),
    )
    .await?;
    Ok(())
}

/// 读取当前支付与凭证状态；返回值不包含任何密钥。
pub async fn status(app_handle: &AppHandle) -> Result<GatewayStatus, String> {
    let gateway = config::resolved_product_gateway(app_handle)?;
    let setting = config::get_store_dat_setting(app_handle);
    if gateway.gateway_base_url.is_none() || gateway.control_plane_url.is_none() {
        return Ok(public_status(
            &gateway,
            GatewayPhase::ConfigurationRequired,
            &setting,
        ));
    }
    if credential_configured(app_handle, &gateway.credential_ref).await? {
        return Ok(public_status(&gateway, GatewayPhase::Active, &setting));
    }
    let phase = if pending_checkout()?.is_some() {
        GatewayPhase::Pending
    } else {
        GatewayPhase::NeedsCheckout
    };
    Ok(public_status(&gateway, phase, &setting))
}

/// 创建支付会话并由桌面宿主打开系统浏览器。
pub async fn start_checkout(app_handle: &AppHandle) -> Result<GatewayStatus, String> {
    let gateway = configured_gateway(app_handle)?;
    let control_plane = gateway.control_plane_url.as_deref().ok_or_else(|| {
        "JOYHOUSE_GATEWAY_NOT_CONFIGURED: control-plane URL is required".to_string()
    })?;
    let request = CheckoutRequest {
        contract_version: gateway.contract_version,
        product: "joyhouse-desktop",
        app_version: app_handle.package_info().version.to_string(),
        provider: &gateway.provider,
        models: gateway
            .models
            .iter()
            .map(|model| model.id.as_str())
            .collect(),
    };
    let client = reqwest::Client::builder()
        .timeout(CONTROL_PLANE_TIMEOUT)
        .build()
        .map_err(|_| "JOYHOUSE_CHECKOUT: unable to create control-plane client".to_string())?;
    let response = client
        .post(control_plane_endpoint(control_plane, None)?)
        .json(&request)
        .send()
        .await
        .map_err(|_| "JOYHOUSE_CHECKOUT: control plane is unavailable".to_string())?;
    if !response.status().is_success() {
        return Err(format!(
            "JOYHOUSE_CHECKOUT: control plane returned HTTP {}",
            response.status().as_u16()
        ));
    }
    let created = validate_checkout_created(
        response
            .json::<CheckoutCreated>()
            .await
            .map_err(|_| "JOYHOUSE_CHECKOUT_RESPONSE: malformed response".to_string())?,
    )?;
    app_handle
        .opener()
        .open_url(&created.checkout_url, None::<&str>)
        .map_err(|_| "JOYHOUSE_CHECKOUT_OPEN: unable to open the system browser".to_string())?;
    replace_pending_checkout(Some(PendingCheckout {
        id: created.checkout_id,
        poll_token: created.poll_token,
    }))?;
    let setting = config::get_store_dat_setting(app_handle);
    Ok(public_status(&gateway, GatewayPhase::Pending, &setting))
}

/// 查询支付结果；激活后把 token 单向写入本机 DSH 凭证服务。
pub async fn sync(app_handle: &AppHandle) -> Result<GatewayStatus, String> {
    let gateway = configured_gateway(app_handle)?;
    let mut setting = config::get_store_dat_setting(app_handle);
    let Some(pending) = pending_checkout()? else {
        return status(app_handle).await;
    };
    let control_plane = gateway.control_plane_url.as_deref().ok_or_else(|| {
        "JOYHOUSE_GATEWAY_NOT_CONFIGURED: control-plane URL is required".to_string()
    })?;
    let client = reqwest::Client::builder()
        .timeout(CONTROL_PLANE_TIMEOUT)
        .build()
        .map_err(|_| "JOYHOUSE_ACTIVATION: unable to create control-plane client".to_string())?;
    let response = client
        .get(control_plane_endpoint(control_plane, Some(&pending.id))?)
        .bearer_auth(&pending.poll_token)
        .send()
        .await
        .map_err(|_| "JOYHOUSE_ACTIVATION: control plane is unavailable".to_string())?;
    if matches!(response.status().as_u16(), 401 | 404 | 410) {
        replace_pending_checkout(None)?;
        return Ok(public_status(
            &gateway,
            GatewayPhase::NeedsCheckout,
            &setting,
        ));
    }
    if !response.status().is_success() {
        return Err(format!(
            "JOYHOUSE_ACTIVATION: control plane returned HTTP {}",
            response.status().as_u16()
        ));
    }
    let state = response
        .json::<CheckoutState>()
        .await
        .map_err(|_| "JOYHOUSE_ACTIVATION_RESPONSE: malformed response".to_string())?;
    match state.status.as_str() {
        "pending" => Ok(public_status(&gateway, GatewayPhase::Pending, &setting)),
        "expired" | "cancelled" => {
            replace_pending_checkout(None)?;
            Ok(public_status(
                &gateway,
                GatewayPhase::NeedsCheckout,
                &setting,
            ))
        }
        "active" => {
            let token = state.gateway_token.as_deref().ok_or_else(|| {
                "JOYHOUSE_ACTIVATION_RESPONSE: active checkout has no gateway token".to_string()
            })?;
            let entitlement = state.entitlement.ok_or_else(|| {
                "JOYHOUSE_ACTIVATION_RESPONSE: active checkout has no entitlement".to_string()
            })?;
            store_gateway_token(app_handle, &gateway.credential_ref, token).await?;
            replace_pending_checkout(None)?;
            setting.joyhouse_account_label = state
                .account
                .and_then(|account| account.display_name)
                .filter(|value| !value.trim().is_empty());
            setting.joyhouse_plan = Some(entitlement.plan);
            setting.joyhouse_entitlement_expires_at = entitlement.expires_at;
            config::set_store_dat_setting(app_handle, setting.clone());
            Ok(public_status(&gateway, GatewayPhase::Active, &setting))
        }
        _ => Err("JOYHOUSE_ACTIVATION_RESPONSE: unknown checkout status".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn harness_remote_wire_contract_and_credential_projection() {
        let request = dsh_rpc_body("test", "credentials/describe", json!({"refs":["TEST_REF"]}));
        assert_eq!(request["method"], "credentials/describe");
        assert_eq!(request["payload"], json!({"args":{"refs":["TEST_REF"]}}));
        assert!(credential_present(&json!({"TEST_REF":{"configured":true}}), "TEST_REF"));
        assert!(!credential_present(&json!({}), "TEST_REF"));
        assert!(!credential_present(&json!({"TEST_REF":{"configured":false}}), "TEST_REF"));
    }

    #[test]
    fn endpoint_appends_contract_path_and_escapes_checkout_id() {
        let url =
            control_plane_endpoint("https://account.example/api", Some("checkout / 1")).unwrap();
        assert_eq!(
            url.as_str(),
            "https://account.example/api/v1/desktop/checkouts/checkout%20%2F%201"
        );
    }

    #[test]
    fn checkout_url_requires_https_or_loopback() {
        assert!(validate_checkout_created(CheckoutCreated {
            checkout_id: "checkout-1".to_string(),
            checkout_url: "https://pay.example/checkout/1".to_string(),
            poll_token: "poll-secret".to_string(),
        })
        .is_ok());
        assert!(validate_checkout_created(CheckoutCreated {
            checkout_id: "checkout-1".to_string(),
            checkout_url: "http://pay.example/checkout/1".to_string(),
            poll_token: "poll-secret".to_string(),
        })
        .is_err());
    }

    #[test]
    fn public_status_never_has_a_credential_field() {
        let gateway = config::ProductGateway {
            contract_version: 1,
            provider: "joyhouse".to_string(),
            display_name: "JoyHouse Gateway".to_string(),
            credential_ref: "JOYHOUSE_GATEWAY_TOKEN".to_string(),
            protocol: "openai-completions".to_string(),
            gateway_base_url: None,
            control_plane_url: None,
            models: vec![],
        };
        let status = public_status(
            &gateway,
            GatewayPhase::NeedsCheckout,
            &config::Setting::default(),
        );
        let serialized = serde_json::to_value(status).unwrap();
        assert!(serialized.get("credentialRef").is_none());
        assert!(serialized.get("token").is_none());
        assert!(serialized.get("gatewayToken").is_none());
        assert!(serialized.get("pollToken").is_none());
    }
}
