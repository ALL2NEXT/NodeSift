use super::{CoreKind, sing_box, xray};
use reqwest::{Client, Proxy, redirect::Policy};
use serde_json::Value;
use std::sync::{Arc, Mutex, Weak};
use std::{
    fs,
    net::TcpListener,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tempfile::TempDir;
use tokio::net::TcpStream;

static CONFIG_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub(crate) struct CoreProcess {
    child: Child,
    _engine: Arc<TempDir>,
    directory: PathBuf,
    port: u16,
}

fn core_config(
    kind: CoreKind,
    port: u16,
    outbound: Option<Value>,
    endpoint: Option<Value>,
) -> Result<Value, String> {
    match kind {
        CoreKind::SingBox => sing_box::config(port, outbound, endpoint),
        CoreKind::Xray => xray::config(port, outbound, endpoint),
    }
}
impl CoreProcess {
    pub(crate) async fn start(
        _app: &tauri::AppHandle,
        kind: CoreKind,
        outbound: Option<Value>,
        endpoint: Option<Value>,
    ) -> Result<Self, String> {
        Self::start_binary(kind, outbound, endpoint).await
    }

    async fn start_binary(
        kind: CoreKind,
        outbound: Option<Value>,
        endpoint: Option<Value>,
    ) -> Result<Self, String> {
        Self::spawn_binary(kind, outbound, endpoint)?
            .wait_until_ready(kind)
            .await
    }

    fn spawn_binary(
        kind: CoreKind,
        outbound: Option<Value>,
        endpoint: Option<Value>,
    ) -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| format!("无法分配本地测试端口：{error}"))?;
        let port = listener
            .local_addr()
            .map_err(|error| format!("无法读取本地测试端口：{error}"))?
            .port();
        drop(listener);

        let config = core_config(kind, port, outbound, endpoint)?;
        let contents = serde_json::to_vec_pretty(&config).map_err(|error| error.to_string())?;
        let engine = embedded_engine(kind).map_err(|e| format!("{}: {e}", kind.name()))?;
        let binary = engine.path().join(kind.executable());
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let sequence = CONFIG_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let directory = std::env::temp_dir().join(format!(
            "NodeSift-node-test-{}-{stamp}-{sequence}",
            std::process::id()
        ));
        fs::create_dir(&directory).map_err(|error| format!("无法创建测试配置目录：{error}"))?;

        let config_path = directory.join("config.json");
        if let Err(error) = fs::write(&config_path, contents) {
            let _ = fs::remove_dir_all(&directory);
            return Err(format!("无法写入测试配置：{error}"));
        }

        let mut command = Command::new(&binary);
        command
            .arg("run")
            .arg("-c")
            .arg(&config_path)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                let _ = fs::remove_dir_all(&directory);
                return Err(format!("无法启动 {}：{error}", kind.name()));
            }
        };
        Ok(Self {
            child,
            _engine: engine,
            directory,
            port,
        })
    }

    // 在首次等待前接管子进程，确保任务取消时也能结束进程并清理凭据。
    async fn wait_until_ready(mut self, kind: CoreKind) -> Result<Self, String> {
        for _ in 0..50 {
            if let Ok(Some(status)) = self.child.try_wait() {
                return Err(format!("{} 启动失败，退出码：{status}", kind.name()));
            }
            if TcpStream::connect(("127.0.0.1", self.port)).await.is_ok() {
                return Ok(self);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        Err(format!("{} 启动超时", kind.name()))
    }

    pub(crate) fn proxy_client(&self, timeout_ms: u64) -> Result<Client, String> {
        let proxy = Proxy::all(format!("http://127.0.0.1:{}", self.port))
            .map_err(|error| format!("无法创建本地代理：{error}"))?;
        Client::builder()
            .proxy(proxy)
            .redirect(Policy::limited(5))
            .timeout(Duration::from_millis(timeout_ms))
            .build()
            .map_err(|error| format!("无法创建测试 HTTP 客户端：{error}"))
    }
}

impl Drop for CoreProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.directory);
    }
}

// Concurrent probes share one extraction. The last process releases the directory after wait().
fn embedded_engine(kind: CoreKind) -> std::io::Result<Arc<TempDir>> {
    static SING: Mutex<Weak<TempDir>> = Mutex::new(Weak::new());
    static XRAY: Mutex<Weak<TempDir>> = Mutex::new(Weak::new());
    let (slot, bytes): (_, &[u8]) = match kind {
        CoreKind::SingBox => (
            &SING,
            include_bytes!(concat!(env!("OUT_DIR"), "/sing-box.exe")),
        ),
        CoreKind::Xray => (&XRAY, include_bytes!(concat!(env!("OUT_DIR"), "/xray.exe"))),
    };
    let mut cached = slot.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(dir) = cached.upgrade() {
        return Ok(dir);
    }
    let dir = Arc::new(
        tempfile::Builder::new()
            .prefix("NodeSift-engine-")
            .tempdir()?,
    );
    fs::write(dir.path().join(kind.executable()), bytes)?;
    if kind == CoreKind::SingBox {
        fs::write(
            dir.path().join("libcronet.dll"),
            include_bytes!(concat!(env!("OUT_DIR"), "/libcronet.dll")),
        )?;
    }
    *cached = Arc::downgrade(&dir);
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(windows)]
    #[tokio::test]
    async fn rejected_core_config_removes_its_temporary_directory() {
        let kind = CoreKind::Xray;
        let process = CoreProcess::spawn_binary(
            kind,
            Some(json!({ "protocol": "invalid-for-test", "tag": "proxy" })),
            None,
        )
        .unwrap();
        let directory = process.directory.clone();
        assert!(process.wait_until_ready(kind).await.is_err());
        assert!(!directory.exists());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn aborting_a_test_drops_its_core_process_and_configuration() {
        let kind = CoreKind::SingBox;
        let process = CoreProcess::start_binary(
            kind,
            Some(json!({ "type": "direct", "tag": "proxy" })),
            None,
        )
        .await
        .unwrap();
        let directory = process.directory.clone();
        let port = process.port;
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            started_tx.send(()).unwrap();
            std::future::pending::<()>().await;
            drop(process);
        });
        started_rx.await.unwrap();
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert!(!directory.exists());
        assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
    }

    #[test]
    fn core_configs_use_the_requested_core_and_require_proxy_outbounds() {
        let sing = core_config(
            CoreKind::SingBox,
            1234,
            Some(json!({ "type": "direct", "tag": "proxy" })),
            None,
        )
        .unwrap();
        assert_eq!(sing["inbounds"][0]["type"], "mixed");
        assert_eq!(sing["route"]["final"], "proxy");
        let xray = core_config(
            CoreKind::Xray,
            1234,
            Some(json!({ "protocol": "freedom", "tag": "proxy" })),
            None,
        )
        .unwrap();
        assert_eq!(xray["inbounds"][0]["protocol"], "http");
        assert_eq!(xray["outbounds"][0]["protocol"], "freedom");
        assert!(core_config(CoreKind::Xray, 1234, None, None).is_err());
        assert!(core_config(CoreKind::Xray, 1234, Some(json!({})), Some(json!({}))).is_err());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn both_packaged_cores_proxy_requests_and_clean_up() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        for (kind, outbound) in [
            (
                CoreKind::SingBox,
                json!({ "type": "direct", "tag": "proxy" }),
            ),
            (
                CoreKind::Xray,
                json!({ "protocol": "freedom", "tag": "proxy" }),
            ),
        ] {
            let server = tokio::net::TcpListener::bind(("127.0.0.1", 0))
                .await
                .unwrap();
            let address = server.local_addr().unwrap();
            let response = tokio::spawn(async move {
                let (mut socket, _) = server.accept().await.unwrap();
                let mut buffer = [0_u8; 4096];
                assert!(socket.read(&mut buffer).await.unwrap() > 0);
                socket
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                    )
                    .await
                    .unwrap();
            });
            let core = CoreProcess::start_binary(kind, Some(outbound), None)
                .await
                .unwrap();
            let directory = core.directory.clone();
            let body = core
                .proxy_client(5_000)
                .unwrap()
                .get(format!("http://{address}/"))
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap();
            assert_eq!(body, "ok");
            response.await.unwrap();
            drop(core);
            assert!(!directory.exists(), "temporary core config must be removed");
        }
    }
}
