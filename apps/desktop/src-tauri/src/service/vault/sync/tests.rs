//! 两台独立设备的真实文件同步测试；网络故障通过内存远端确定性注入。
use super::engine::*;
use async_trait::async_trait;
use std::{collections::BTreeMap, fs, sync::Mutex};

#[derive(Default)]
struct Cloud {
    inner: Mutex<(u64, BTreeMap<String, (Head, Option<Vec<u8>>)>)>,
    offline: Mutex<bool>,
    lose_ack: Mutex<bool>,
}
#[async_trait]
impl Remote for Cloud {
    async fn manifest(&self) -> Result<Vec<Head>, String> {
        if *self.offline.lock().unwrap() {
            return Err("offline".into());
        }
        Ok(self
            .inner
            .lock()
            .unwrap()
            .1
            .values()
            .map(|(h, _)| h.clone())
            .collect())
    }
    async fn read(&self, head: &Head) -> Result<Option<Vec<u8>>, String> {
        Ok(self
            .inner
            .lock()
            .unwrap()
            .1
            .get(&head.path)
            .and_then(|(_, b)| b.clone()))
    }
    async fn commit(&self, path: &str, base: u64, data: Option<Vec<u8>>) -> Result<Head, String> {
        let mut inner = self.inner.lock().unwrap();
        if inner.1.get(path).map(|(h, _)| h.rev).unwrap_or(0) != base {
            return Err("conflict".into());
        }
        inner.0 += 1;
        let head = Head {
            path: path.into(),
            rev: inner.0,
            hash: data.as_ref().map(|b| hash(b)),
        };
        inner.1.insert(path.into(), (head.clone(), data));
        if std::mem::take(&mut *self.lose_ack.lock().unwrap()) {
            return Err("lost acknowledgement".into());
        }
        Ok(head)
    }
}
struct Temp(std::path::PathBuf);
impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "jh-sync-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[tokio::test]
async fn two_devices_offline_conflicts_deletion_and_retry() {
    let a = Temp::new();
    let b = Temp::new();
    let remote = Cloud::default();
    let mut sa = State::default();
    let mut sb = State::default();
    put_local(&a.0, "notes/day.md", b"original").unwrap();
    put_local(&a.0, "attachments/a.png", b"image").unwrap();
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert_eq!(fs::read(b.0.join("attachments/a.png")).unwrap(), b"image");
    put_local(&a.0, "notes/day.md", b"A offline").unwrap();
    put_local(&b.0, "notes/day.md", b"B editing").unwrap();
    *remote.offline.lock().unwrap() = true;
    assert!(synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .is_err());
    assert_eq!(fs::read(a.0.join("notes/day.md")).unwrap(), b"A offline");
    *remote.offline.lock().unwrap() = false;
    synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
        .await
        .unwrap();
    let result = synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert_eq!(result.conflicts, 1);
    let copy = copy_path("notes/day.md", "conflict", b"A offline");
    assert_eq!(fs::read(a.0.join(&copy)).unwrap(), b"A offline");
    assert_eq!(fs::read(a.0.join("notes/day.md")).unwrap(), b"B editing");
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert!(b.0.join(copy).exists());
    fs::remove_file(a.0.join("notes/day.md")).unwrap();
    put_local(&b.0, "notes/day.md", b"B after deletion").unwrap();
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert_eq!(
        synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
            .await
            .unwrap()
            .conflicts,
        1
    );
    assert!(!b.0.join("notes/day.md").exists());
    assert!(b
        .0
        .join(copy_path("notes/day.md", "conflict", b"B after deletion"))
        .exists());
    put_local(&a.0, "retry.md", b"ack").unwrap();
    *remote.lose_ack.lock().unwrap() = true;
    assert!(synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .is_err());
    let revision = remote.inner.lock().unwrap().0;
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert_eq!(remote.inner.lock().unwrap().0, revision);
}

#[tokio::test]
async fn first_connection_preserves_both_libraries_and_checkpoint_failure_recovers() {
    let a = Temp::new();
    let b = Temp::new();
    let remote = Cloud::default();
    put_local(&a.0, "a.md", b"cloud").unwrap();
    put_local(&b.0, "a.md", b"local").unwrap();
    synchronize(&a.0, &mut State::default(), &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert!(synchronize(&b.0, &mut State::default(), &remote, &|_| Err(
        "disk full".into()
    ))
    .await
    .is_err());
    assert_eq!(
        fs::read(b.0.join(copy_path("a.md", "conflict", b"local"))).unwrap(),
        b"local"
    );
    let report = synchronize(&b.0, &mut State::default(), &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert_eq!(report.conflicts, 0);
    assert_eq!(fs::read(b.0.join("a.md")).unwrap(), b"cloud");
}

#[test]
fn validate_paths_and_restore_never_overwrites() {
    let dir = Temp::new();
    put_local(&dir.0, "a.md", b"latest").unwrap();
    let restored = preserve(&dir.0, "a.md", "restored", b"older").unwrap();
    assert_eq!(fs::read(dir.0.join("a.md")).unwrap(), b"latest");
    assert_eq!(fs::read(dir.0.join(restored)).unwrap(), b"older");
    for p in ["../a.md", ".hidden/a.md", "a.exe", "a\\b.md", "a?.md"] {
        assert!(validate_path(p).is_err());
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/tmp", dir.0.join("linked")).unwrap();
        assert!(scan(&dir.0).is_err());
        assert!(put_local(&dir.0, "linked/no.md", b"bad").is_err());
    }
}

#[tokio::test]
async fn remote_rollback_is_never_treated_as_file_deletion() {
    let a = Temp::new();
    let remote = Cloud::default();
    let mut state = State::default();
    put_local(&a.0, "a.md", b"keep").unwrap();
    synchronize(&a.0, &mut state, &remote, &|_| Ok(()))
        .await
        .unwrap();
    remote.inner.lock().unwrap().1.clear();
    assert!(synchronize(&a.0, &mut state, &remote, &|_| Ok(()))
        .await
        .unwrap_err()
        .starts_with("SYNC_REMOTE_ROLLBACK"));
    assert_eq!(fs::read(a.0.join("a.md")).unwrap(), b"keep");
}

#[tokio::test]
async fn local_delete_and_remote_edit_recovers_edited_file() {
    let a = Temp::new();
    let b = Temp::new();
    let remote = Cloud::default();
    let mut sa = State::default();
    let mut sb = State::default();
    put_local(&a.0, "a.md", b"original").unwrap();
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
        .await
        .unwrap();
    fs::remove_file(a.0.join("a.md")).unwrap();
    put_local(&b.0, "a.md", b"new").unwrap();
    synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
        .await
        .unwrap();
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert_eq!(fs::read(a.0.join("a.md")).unwrap(), b"new");
}

#[test]
fn connection_transport_rejects_plain_http_and_embedded_secrets() {
    use super::remote::{validate, Connection};
    let mut connection = Connection {
        protocol: 1,
        endpoint: "https://sync.example.com/base".into(),
        vault: "personal".into(),
        account: "alice".into(),
        token: "a".repeat(64),
    };
    assert!(validate(&connection).is_ok());
    for endpoint in [
        "http://remote.example.com",
        "https://user:pass@example.com",
        "https://example.com/?token=x",
        "file:///tmp/a",
        "https://example.com/#fragment",
    ] {
        connection.endpoint = endpoint.into();
        assert!(validate(&connection).is_err());
    }
    connection.endpoint = "http://127.0.0.1:4410".into();
    assert!(validate(&connection).is_ok());
}

/// 显式使用独立 smoke 云库，临时目录内模拟两台设备，禁止真实资料参与验收。
#[tokio::test]
#[ignore = "requires JOYHOUSE_SYNC_TEST_CONNECTION pointing to a smoke- cloud vault"]
async fn deployed_https_roundtrip() {
    use super::remote::{Connection, HttpRemote};
    let config_path =
        std::env::var("JOYHOUSE_SYNC_TEST_CONNECTION").expect("connection file required");
    let connection: Connection = serde_json::from_slice(&fs::read(config_path).unwrap()).unwrap();
    assert!(connection.vault.starts_with("smoke-"));
    let remote = HttpRemote::new(connection).unwrap();
    let a = Temp::new();
    let b = Temp::new();
    let mut sa = State::default();
    let mut sb = State::default();
    let path = format!(
        "https-{}.md",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    );
    let picture = path.replace(".md", ".png");
    let original = format!("# 日志\n\n![[{picture}]]\n");
    put_local(&a.0, &path, original.as_bytes()).unwrap();
    put_local(&a.0, &picture, &[137, 80, 78, 71, 13, 10, 26, 10]).unwrap();
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    let first = sa.heads[&path].clone();
    synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert_eq!(fs::read(b.0.join(&path)).unwrap(), original.as_bytes());
    assert_eq!(
        fs::read(b.0.join(&picture)).unwrap(),
        [137, 80, 78, 71, 13, 10, 26, 10]
    );
    put_local(&a.0, &path, b"A offline change").unwrap();
    put_local(&b.0, &path, b"B concurrent change").unwrap();
    synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert_eq!(
        synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
            .await
            .unwrap()
            .conflicts,
        1
    );
    let copy = copy_path(&path, "conflict", b"A offline change");
    assert_eq!(fs::read(a.0.join(&copy)).unwrap(), b"A offline change");
    let history = remote
        .request("history", &[("path", path.clone())], None)
        .await
        .unwrap();
    assert!(history.as_array().unwrap().len() >= 2);
    let old = remote.version(&path, first.rev).await.unwrap().unwrap();
    assert_eq!(old, original.as_bytes());
    let restored = preserve(&a.0, &path, "restored", &old).unwrap();
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert_eq!(fs::read(b.0.join(&restored)).unwrap(), old);
    fs::remove_file(a.0.join(&path)).unwrap();
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
    synchronize(&b.0, &mut sb, &remote, &|_| Ok(()))
        .await
        .unwrap();
    assert!(!b.0.join(&path).exists());
    // 测试对象仅属于隔离云库，结束时给剩余探针文件写入墓碑。
    for cleanup in [&copy, &restored, &picture] {
        fs::remove_file(a.0.join(cleanup)).unwrap();
    }
    synchronize(&a.0, &mut sa, &remote, &|_| Ok(()))
        .await
        .unwrap();
}
