//! 仅宿主携带设备凭据访问同步服务；禁止重定向，限制响应大小。
use super::engine::{hash, validate_data, Head, Remote};
use async_trait::async_trait;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Serialize, Deserialize)]
pub struct Connection {
    pub protocol: u32,
    pub endpoint: String,
    pub vault: String,
    pub account: String,
    pub token: String,
}
pub fn validate(connection: &Connection) -> Result<(), String> {
    let url =
        reqwest::Url::parse(&connection.endpoint).map_err(|_| "SYNC_CONFIG_INVALID: endpoint")?;
    let local = url.scheme() == "http"
        && matches!(
            url.host_str(),
            Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
        );
    if connection.protocol != 1
        || (url.scheme() != "https" && !local)
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("SYNC_CONFIG_INVALID: HTTPS required except loopback".into());
    }
    for id in [&connection.vault, &connection.account] {
        if id.is_empty()
            || id.len() > 80
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err("SYNC_CONFIG_INVALID: account or vault".into());
        }
    }
    if connection.token.len() != 64 || !connection.token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("SYNC_CONFIG_INVALID: device credential".into());
    }
    Ok(())
}
pub struct HttpRemote {
    connection: Connection,
    client: reqwest::Client,
}
impl HttpRemote {
    pub fn new(connection: Connection) -> Result<Self, String> {
        validate(&connection)?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(20))
            .build()
            .map_err(|_| "SYNC_NETWORK_FAILED: client")?;
        Ok(Self { connection, client })
    }
    pub async fn request(
        &self,
        action: &str,
        params: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Value, String> {
        let mut url = reqwest::Url::parse(&self.connection.endpoint)
            .map_err(|_| "SYNC_CONFIG_INVALID: URL")?;
        url.path_segments_mut()
            .map_err(|_| "SYNC_CONFIG_INVALID: URL")?
            .pop_if_empty()
            .extend(["v1", "vaults", &self.connection.vault, action]);
        url.query_pairs_mut()
            .extend_pairs(params.iter().map(|(k, v)| (*k, v)));
        let req = if let Some(data) = body {
            self.client.post(url).json(&data)
        } else {
            self.client.get(url)
        };
        let mut response = req
            .bearer_auth(&self.connection.token)
            .send()
            .await
            .map_err(|_| "SYNC_OFFLINE: connection failed; local files retained")?;
        if !response.status().is_success() {
            return Err(format!(
                "SYNC_HTTP_{}: request rejected",
                response.status().as_u16()
            ));
        }
        let mut data = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "SYNC_OFFLINE: incomplete response")?
        {
            if data.len() + chunk.len() > 15 * 1024 * 1024 {
                return Err("SYNC_RESPONSE_TOO_LARGE: request rejected".into());
            }
            data.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&data).map_err(|_| "SYNC_INVALID_RESPONSE: JSON".into())
    }
    pub async fn version(&self, path: &str, rev: u64) -> Result<Option<Vec<u8>>, String> {
        let value = self
            .request(
                "version",
                &[("path", path.into()), ("rev", rev.to_string())],
                None,
            )
            .await?;
        if value["path"] != path || value["rev"].as_u64() != Some(rev) {
            return Err("SYNC_INVALID_RESPONSE: version".into());
        }
        let bytes = match value.get("dataBase64") {
            Some(Value::Null) => None,
            Some(Value::String(data)) => Some(
                STANDARD
                    .decode(data)
                    .map_err(|_| "SYNC_INVALID_RESPONSE: base64")?,
            ),
            _ => return Err("SYNC_INVALID_RESPONSE: content".into()),
        };
        if let Some(ref content) = bytes {
            validate_data(path, content)?;
        }
        if bytes.as_ref().map(|b| hash(b)) != value["hash"].as_str().map(String::from) {
            return Err("SYNC_HASH_MISMATCH: version".into());
        }
        Ok(bytes)
    }
}
#[async_trait]
impl Remote for HttpRemote {
    async fn manifest(&self) -> Result<Vec<Head>, String> {
        serde_json::from_value(self.request("manifest", &[], None).await?)
            .map_err(|_| "SYNC_INVALID_RESPONSE: manifest".into())
    }
    async fn read(&self, head: &Head) -> Result<Option<Vec<u8>>, String> {
        if head.rev == 0 {
            return Ok(None);
        }
        self.version(&head.path, head.rev).await
    }
    async fn commit(&self, path: &str, base: u64, data: Option<Vec<u8>>) -> Result<Head, String> {
        serde_json::from_value(self.request("commit", &[], Some(json!({"path":path,"baseRev":base,"dataBase64":data.map(|d|STANDARD.encode(d))}))).await?).map_err(|_| "SYNC_INVALID_RESPONSE: commit".into())
    }
}
