use super::mihomo;
use reqwest::{Client, Proxy, redirect::Policy};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use std::{
    fs,
    net::TcpListener,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
use tempfile::TempDir;
use tokio::net::TcpStream;

static CONFIG_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
pub(crate) struct EmbeddedEngine {
    directory: Mutex<Option<Arc<TempDir>>>,
}

impl EmbeddedEngine {
    pub(crate) fn load(&self) -> std::io::Result<Arc<TempDir>> {
        let mut cached = self
            .directory
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if let Some(dir) = cached.as_ref() {
            return Ok(dir.clone());
        }
        let dir = Arc::new(
            tempfile::Builder::new()
                .prefix("NodeSift-engine-")
                .tempdir()?,
        );
        fs::write(
            dir.path().join("mihomo.exe"),
            include_bytes!(concat!(env!("OUT_DIR"), "/mihomo.exe")),
        )?;
        *cached = Some(dir.clone());
        Ok(dir)
    }

    pub(crate) fn clear(&self) {
        self.directory
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
    }
}

pub(crate) struct CoreProcess {
    child: Child,
    _engine: Arc<TempDir>,
    directory: PathBuf,
    port: u16,
    api_port: Option<u16>,
}

fn local_port() -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|error| format!("无法分配本地测试端口：{error}"))?;
    let port = listener
        .local_addr()
        .map_err(|error| format!("无法读取本地测试端口：{error}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn core_config(port: u16, api_port: Option<u16>, proxy: Option<Value>) -> Result<Value, String> {
    mihomo::config(port, proxy, api_port)
}

impl CoreProcess {
    pub(crate) async fn start(
        app: &tauri::AppHandle,
        proxy: Option<Value>,
        url204: bool,
    ) -> Result<Self, String> {
        let engine = app
            .state::<EmbeddedEngine>()
            .load()
            .map_err(|error| format!("Mihomo: {error}"))?;
        Self::spawn_binary(proxy, url204, engine)?
            .wait_until_ready()
            .await
    }

    #[cfg(test)]
    async fn start_binary(proxy: Option<Value>, url204: bool) -> Result<Self, String> {
        let engine = EmbeddedEngine::default()
            .load()
            .map_err(|error| format!("Mihomo: {error}"))?;
        Self::spawn_binary(proxy, url204, engine)?
            .wait_until_ready()
            .await
    }

    fn spawn_binary(
        proxy: Option<Value>,
        url204: bool,
        engine: Arc<TempDir>,
    ) -> Result<Self, String> {
        let port = local_port()?;
        // 204 延迟测试复用 Mihomo 原生 Clash API，需要一个环回控制端口。
        let api_port = if url204 { Some(local_port()?) } else { None };

        let config = core_config(port, api_port, proxy)?;
        let contents = serde_json::to_vec_pretty(&config).map_err(|error| error.to_string())?;
        let binary = engine.path().join("mihomo.exe");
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
            .arg("-d")
            .arg(&directory)
            .arg("-f")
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
                return Err(format!("无法启动 Mihomo：{error}"));
            }
        };
        Ok(Self {
            child,
            _engine: engine,
            directory,
            port,
            api_port,
        })
    }

    pub(crate) fn api_port(&self) -> Option<u16> {
        self.api_port
    }

    // 在首次等待前接管子进程，确保任务取消时也能结束进程并清理凭据。
    async fn wait_until_ready(mut self) -> Result<Self, String> {
        for _ in 0..50 {
            if let Ok(Some(status)) = self.child.try_wait() {
                return Err(format!("Mihomo 启动失败，退出码：{status}"));
            }
            let proxy_ready = TcpStream::connect(("127.0.0.1", self.port)).await.is_ok();
            let api_ready = match self.api_port {
                Some(port) => TcpStream::connect(("127.0.0.1", port)).await.is_ok(),
                None => true,
            };
            if proxy_ready && api_ready {
                return Ok(self);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        Err("Mihomo 启动超时".to_string())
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn core_configs_require_a_proxy_and_enable_the_clash_api_when_requested() {
        let proxy = json!({
            "name": "proxy",
            "type": "socks5",
            "server": "127.0.0.1",
            "port": 1080
        });
        let plain = core_config(1234, None, Some(proxy)).unwrap();
        assert_eq!(plain["mixed-port"], 1234);
        assert_eq!(plain["rules"][0], "MATCH,proxy");
        assert!(plain.get("external-controller").is_none());
        assert!(core_config(1234, None, None).is_err());

        let with_api = core_config(
            1234,
            Some(5678),
            Some(json!({ "name": "proxy", "type": "direct" })),
        )
        .unwrap();
        assert_eq!(with_api["external-controller"], "127.0.0.1:5678");
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn rejected_core_config_removes_its_temporary_directory() {
        let process = CoreProcess::spawn_binary(
            Some(json!({
                "name": "proxy",
                "type": "invalid-for-test",
                "server": "127.0.0.1",
                "port": 1
            })),
            false,
            EmbeddedEngine::default().load().unwrap(),
        )
        .unwrap();
        let directory = process.directory.clone();
        assert!(process.wait_until_ready().await.is_err());
        assert!(!directory.exists());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn aborting_a_test_drops_its_core_process_and_configuration() {
        let process = CoreProcess::start_binary(
            Some(json!({
                "name": "proxy",
                "type": "socks5",
                "server": "127.0.0.1",
                "port": 9
            })),
            false,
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

    #[cfg(windows)]
    #[tokio::test]
    async fn packaged_core_proxies_requests_and_cleans_up() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let server = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let address = server.local_addr().unwrap();
        let response = tokio::spawn(async move {
            let (mut socket, _) = server.accept().await.unwrap();
            let mut buffer = [0_u8; 4096];
            assert!(socket.read(&mut buffer).await.unwrap() > 0);
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .await
                .unwrap();
        });
        let core =
            CoreProcess::start_binary(Some(json!({ "name": "proxy", "type": "direct" })), false)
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

    #[test]
    fn embedded_engine_survives_individual_process_lifetimes() {
        let engine = EmbeddedEngine::default();
        let first = engine.load().unwrap();
        let path = first.path().to_path_buf();
        drop(first);
        let second = engine.load().unwrap();
        assert_eq!(second.path(), path);
        assert!(path.join("mihomo.exe").is_file());
        drop(second);
        engine.clear();
        assert!(!path.exists());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn packaged_core_clash_api_runs_single_url204_probe() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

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
                    b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
        });
        let core =
            CoreProcess::start_binary(Some(json!({ "name": "proxy", "type": "direct" })), true)
                .await
                .unwrap();
        let api_port = core.api_port().unwrap();
        let result = reqwest::Client::new()
            .get(format!("http://127.0.0.1:{api_port}/proxies/proxy/delay"))
            .query(&[
                ("url", format!("http://{address}/generate_204")),
                ("timeout", "2000".to_string()),
            ])
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .unwrap();
        assert!(result.status().is_success(), "{}", result.status());
        let bytes = result.bytes().await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert!(body["delay"].as_u64().is_some(), "{body}");
        response.await.unwrap();
    }
}
