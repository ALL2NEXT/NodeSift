use super::model::{FetchedSubscription, RequestOptions};
use crate::{
    infrastructure::network::{ReadBodyError, pinned_client, read_body, resolve_addresses},
    shared::CommandError,
};
use percent_encoding::percent_decode_str;
use reqwest::{
    Response, StatusCode,
    header::{ACCEPT, USER_AGENT},
};
use std::{net::SocketAddr, sync::LazyLock, time::Duration};
use url::Url;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_URL_CHARS: usize = 8192;
static DEFAULT_USER_AGENTS: LazyLock<Vec<[String; 2]>> = LazyLock::new(|| {
    serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../src/shared/model/subscription-user-agents.json"
    )))
    .expect("invalid embedded subscription User-Agent presets")
});

fn parse_target(input: &str) -> Result<(Url, Option<(String, String)>), CommandError> {
    let value = input.trim();
    if value.is_empty() {
        return Err(CommandError::new("invalid_url", "订阅 URL 不能为空。"));
    }
    if value.chars().count() > MAX_URL_CHARS || value.contains(['\r', '\n']) {
        return Err(CommandError::new(
            "invalid_url",
            "订阅 URL 过长或包含换行。",
        ));
    }

    let mut url =
        Url::parse(value).map_err(|_| CommandError::new("invalid_url", "订阅 URL 格式无效。"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(CommandError::new(
            "unsupported_scheme",
            "仅支持 HTTP 或 HTTPS 订阅地址。",
        ));
    }
    if url.host_str().is_none() {
        return Err(CommandError::new("invalid_url", "订阅 URL 缺少主机名。"));
    }

    // URL 中的 userinfo 只转换为 Basic Auth，不保留在请求地址和返回信息中。
    let username = percent_decode_str(url.username())
        .decode_utf8_lossy()
        .into_owned();
    let password = url
        .password()
        .map(|value| percent_decode_str(value).decode_utf8_lossy().into_owned());
    let auth = if username.is_empty() {
        None
    } else {
        Some((username, password.unwrap_or_default()))
    };

    url.set_username("")
        .map_err(|_| CommandError::new("invalid_url", "无法清理订阅 URL 中的账号信息。"))?;
    url.set_password(None)
        .map_err(|_| CommandError::new("invalid_url", "无法清理订阅 URL 中的密码信息。"))?;
    url.set_fragment(None);
    Ok((url, auth))
}

fn user_agents(custom: Option<&str>) -> Result<Vec<String>, CommandError> {
    let Some(custom) = custom.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(DEFAULT_USER_AGENTS
            .iter()
            .map(|[_, value]| value.clone())
            .collect());
    };
    if custom.chars().any(char::is_control) {
        return Err(CommandError::new(
            "invalid_user_agent",
            "User-Agent 格式无效。",
        ));
    }
    Ok(vec![custom.to_string()])
}

async fn resolve_target_addresses(url: &Url) -> Result<Vec<SocketAddr>, CommandError> {
    let host = url
        .host_str()
        .ok_or_else(|| CommandError::new("invalid_url", "订阅 URL 缺少主机名。"))?;
    let port = url
        .port_or_known_default()
        .ok_or_else(|| CommandError::new("invalid_url", "订阅 URL 缺少有效端口。"))?;
    let addresses = resolve_addresses(host, port)
        .await
        .map_err(|_| CommandError::new("dns_failed", "无法解析订阅服务器地址。"))?;
    if addresses.is_empty() {
        return Err(CommandError::new(
            "dns_failed",
            "订阅服务器没有可用的网络地址。",
        ));
    }
    Ok(addresses)
}

async fn send_with_redirects(
    start_url: &Url,
    basic_auth: Option<&(String, String)>,
    user_agent: &str,
    options: RequestOptions,
) -> Result<Response, CommandError> {
    // 手动跟随跳转，以便逐跳重做网络策略检查，并只向同源目标转发 Basic Auth。
    let mut url = start_url.clone();
    for redirects in 0..=options.max_redirects {
        let addresses = tokio::time::timeout(CONNECT_TIMEOUT, resolve_target_addresses(&url))
            .await
            .map_err(|_| CommandError::new("dns_timeout", "解析订阅服务器地址超时。"))??;
        let client = pinned_client(
            &url,
            &addresses,
            CONNECT_TIMEOUT,
            Duration::from_secs(options.timeout_seconds),
            options.skip_certificate_verification,
        )
        .map_err(|_| CommandError::new("client_init_failed", "无法初始化本机网络客户端。"))?;
        let mut request = client
            .get(url.clone())
            .header(USER_AGENT, user_agent)
            .header(ACCEPT, "*/*");
        if url.origin() == start_url.origin()
            && let Some((username, password)) = basic_auth
        {
            request = request.basic_auth(username, Some(password));
        }
        let response = request
            .send()
            .await
            .map_err(|error| network_failure(&error))?;
        let status = response.status();
        if !matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
            return Ok(response);
        }
        if redirects >= options.max_redirects {
            return Err(CommandError::new(
                "redirect_failed",
                "订阅地址重定向次数超过限制。",
            ));
        }
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .ok_or_else(|| CommandError::new("redirect_failed", "订阅服务器的重定向地址无效。"))?;
        let next = response
            .url()
            .join(location)
            .map_err(|_| CommandError::new("redirect_failed", "订阅服务器的重定向地址无效。"))?;
        if !matches!(next.scheme(), "http" | "https") {
            return Err(CommandError::new(
                "redirect_failed",
                "重定向目标不是 HTTP(S)。",
            ));
        }
        url = next;
    }
    Err(CommandError::new(
        "redirect_failed",
        "订阅地址重定向次数超过限制。",
    ))
}

fn sanitized_display_url(url: &Url) -> String {
    let mut value = url.clone();
    let _ = value.set_username("");
    let _ = value.set_password(None);
    value.set_fragment(None);
    let has_query = value.query().is_some();
    value.set_query(None);
    if value.path() != "/" {
        value.set_path("/...");
    }
    let mut display = value.to_string();
    if has_query {
        display.push_str("?...");
    }
    display
}

fn network_failure(error: &reqwest::Error) -> CommandError {
    if error.is_timeout() {
        CommandError::new("timeout", "订阅请求超时，请检查网络或稍后重试。")
    } else if error.is_connect() {
        CommandError::new("connect_failed", "无法连接订阅服务器，请检查地址和网络。")
    } else if error.is_redirect() {
        CommandError::new("redirect_failed", "订阅地址重定向失败或次数超过限制。")
    } else {
        CommandError::new("network_error", "订阅请求失败，请检查网络连接。")
    }
}

fn http_failure(status: StatusCode) -> CommandError {
    let message = match status.as_u16() {
        401 => "订阅服务器要求认证，请检查 URL 中的账号密码。",
        403 => "订阅服务器拒绝访问（HTTP 403）。",
        404 => "订阅地址不存在（HTTP 404）。",
        429 => "订阅服务器请求过于频繁（HTTP 429），请稍后重试。",
        500..=599 => "订阅服务器暂时不可用，请稍后重试。",
        _ => "订阅服务器返回了非成功状态。",
    };
    CommandError::with_status("http_error", message, status.as_u16())
}

fn should_retry_with_next_user_agent(status: StatusCode) -> bool {
    matches!(status.as_u16(), 400 | 403 | 406 | 415)
}

#[cfg(test)]
pub(super) async fn fetch_subscription_inner(
    raw_url: &str,
    custom_user_agent: Option<&str>,
    options: RequestOptions,
) -> Result<FetchedSubscription, CommandError> {
    let budget = super::SubscriptionMemoryBudget::new(super::model::MAX_REMOTE_RESPONSE_BYTES);
    fetch_subscription_inner_with_budget(raw_url, custom_user_agent, options, &budget).await
}

pub(super) async fn fetch_subscription_inner_with_budget(
    raw_url: &str,
    custom_user_agent: Option<&str>,
    options: RequestOptions,
    budget: &super::SubscriptionMemoryBudget,
) -> Result<FetchedSubscription, CommandError> {
    let options = options.validate()?;
    let (url, basic_auth) = parse_target(raw_url)?;
    let agents = user_agents(custom_user_agent)?;
    let agent_count = agents.len();
    let mut last_status = None;

    for (index, agent) in agents.iter().enumerate() {
        let response = send_with_redirects(&url, basic_auth.as_ref(), agent, options).await?;
        let status = response.status();
        last_status = Some(status);

        if status.is_success() {
            let content_type = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string);
            let subscription_user_info = response
                .headers()
                .get("subscription-userinfo")
                .and_then(|value| value.to_str().ok())
                .map(str::to_string);
            let final_url = sanitized_display_url(response.url());
            let body = read_body(response, options.max_bytes, budget)
                .await
                .map_err(|error| match error {
                    ReadBodyError::Network(error) => network_failure(&error),
                    ReadBodyError::TooLarge => CommandError::new(
                        "response_too_large",
                        if options.max_bytes >= 1024 * 1024
                            && options.max_bytes % (1024 * 1024) == 0
                        {
                            format!(
                                "远程订阅响应超过 {} MiB 上限。",
                                options.max_bytes / (1024 * 1024)
                            )
                        } else {
                            format!("远程订阅响应超过 {} 字节上限。", options.max_bytes)
                        },
                    ),
                    ReadBodyError::BudgetUnavailable => CommandError::new(
                        "memory_budget_unavailable",
                        "远程订阅并发缓冲已达到内存预算，请稍后重试。",
                    ),
                })?;

            if body.is_empty() {
                if index + 1 < agent_count {
                    continue;
                }
                return Err(CommandError::new(
                    "empty_response",
                    "订阅服务器返回了空内容。",
                ));
            }

            let content = String::from_utf8_lossy(body.bytes())
                .trim_start_matches('\u{feff}')
                .to_string();
            return Ok(FetchedSubscription {
                content,
                final_url,
                content_type,
                subscription_user_info,
                bytes: body.len(),
                used_user_agent: agent.clone(),
            });
        }

        if index + 1 < agent_count && should_retry_with_next_user_agent(status) {
            continue;
        }
        return Err(http_failure(status));
    }

    Err(match last_status {
        Some(status) => http_failure(status),
        None => CommandError::new("network_error", "订阅请求失败，请稍后重试。"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::cancellation::{TaskCancellation, cancellable};
    use std::sync::Arc;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::oneshot,
    };

    async fn serve_once(body: &'static [u8], content_type: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0_u8; 4096];
            let _ = socket.read(&mut buffer).await;
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(header.as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
        });
        format!("http://{address}/subscription")
    }

    fn request_options(skip_certificate_verification: bool) -> RequestOptions {
        RequestOptions {
            skip_certificate_verification,
            ..RequestOptions::default()
        }
    }

    async fn serve_redirects(redirects: usize, body: &'static [u8]) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            for index in 0..=redirects {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buffer = [0_u8; 4096];
                let _ = socket.read(&mut buffer).await;
                let response = if index < redirects {
                    "HTTP/1.1 302 Found\r\nLocation: /subscription\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                } else {
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    )
                };
                socket.write_all(response.as_bytes()).await.unwrap();
                if index == redirects {
                    socket.write_all(body).await.unwrap();
                }
            }
        });
        format!("http://{address}/subscription")
    }

    async fn serve_once_tls(body: &'static [u8], content_type: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let rcgen::CertifiedKey { cert, signing_key } =
            rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
        let key_der =
            tokio_rustls::rustls::pki_types::PrivatePkcs8KeyDer::from(signing_key.serialize_der());
        let config = tokio_rustls::rustls::ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(vec![cert.der().clone()], key_der.into())
            .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(std::sync::Arc::new(config));

        tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = acceptor.accept(socket).await.unwrap();
            let mut buffer = [0_u8; 4096];
            let _ = socket.read(&mut buffer).await;
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(header.as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
        });

        format!("https://localhost:{}/subscription", address.port())
    }

    #[test]
    fn parses_basic_auth_without_keeping_credentials_in_url() {
        let (url, auth) =
            parse_target("https://user%40name:p%40ss@example.com/sub?token=abc").unwrap();
        assert_eq!(url.as_str(), "https://example.com/sub?token=abc");
        assert_eq!(auth, Some(("user@name".to_string(), "p@ss".to_string())));
    }

    #[test]
    fn display_urls_hide_path_and_query_secrets() {
        let raw = Url::parse(
            "https://user:pass@sub.example.test/api/client/subscribe/secret-token?token=private",
        )
        .unwrap();
        assert_eq!(
            sanitized_display_url(&raw),
            "https://sub.example.test/...?..."
        );
    }

    #[tokio::test]
    async fn cancels_an_in_flight_subscription_request() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (accepted_tx, accepted_rx) = oneshot::channel();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0_u8; 4096];
            let _ = socket.read(&mut buffer).await;
            let _ = accepted_tx.send(());
            std::future::pending::<()>().await;
        });

        let cancellation = Arc::new(TaskCancellation::default());
        let task_cancellation = cancellation.clone();
        let url = format!("http://{address}/subscription");
        let request = tokio::spawn(async move {
            cancellable(
                &task_cancellation,
                fetch_subscription_inner(&url, Some("TestClient/1.0"), request_options(false)),
            )
            .await?
        });
        accepted_rx.await.unwrap();
        cancellation.cancel();
        let failure = request.await.unwrap().unwrap_err();
        assert_eq!(failure.code(), "cancelled");
    }

    #[tokio::test]
    async fn rejects_self_signed_certificate_by_default() {
        let url = serve_once_tls(b"vless://node@example.com:443", "text/plain").await;
        let result =
            fetch_subscription_inner(&url, Some("TestClient/1.0"), request_options(false)).await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn allows_self_signed_certificate_when_verification_is_skipped() {
        let url = serve_once_tls(b"vless://node@example.com:443", "text/plain").await;
        let result = fetch_subscription_inner(&url, Some("TestClient/1.0"), request_options(true))
            .await
            .unwrap();
        assert_eq!(result.content, "vless://node@example.com:443");
    }

    #[test]
    fn validates_request_options() {
        let defaults = RequestOptions::default().validate().unwrap();
        assert_eq!(
            defaults.max_redirects,
            super::super::model::DEFAULT_MAX_REDIRECTS
        );
    }

    #[tokio::test]
    async fn honors_configured_redirect_limit() {
        let url = serve_redirects(1, b"vless://node@example.com:443").await;
        let failure = fetch_subscription_inner(
            &url,
            Some("TestClient/1.0"),
            RequestOptions {
                max_redirects: 0,
                ..RequestOptions::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(failure.code(), "redirect_failed");

        let url = serve_redirects(1, b"vless://node@example.com:443").await;
        let result = fetch_subscription_inner(
            &url,
            Some("TestClient/1.0"),
            RequestOptions {
                max_redirects: 1,
                ..RequestOptions::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(result.content, "vless://node@example.com:443");
    }

    #[tokio::test]
    async fn a_cross_origin_redirect_does_not_forward_basic_auth() {
        use tokio::io::{AsyncBufReadExt, BufReader};

        async fn request_headers(socket: &mut tokio::net::TcpStream) -> String {
            let mut headers = String::new();
            let mut reader = BufReader::new(socket);
            while !headers.ends_with("\r\n\r\n") {
                assert_ne!(reader.read_line(&mut headers).await.unwrap(), 0);
            }
            headers.to_ascii_lowercase()
        }

        let start = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let destination = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://test:pass@{}/start", start.local_addr().unwrap());
        let location = format!("http://{}/body", destination.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = start.accept().await.unwrap();
            let headers = request_headers(&mut socket).await;
            assert!(headers.contains("\r\nauthorization: basic "));
            socket
                .write_all(format!(
                    "HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                ).as_bytes())
                .await
                .unwrap();

            let (mut socket, _) = destination.accept().await.unwrap();
            let headers = request_headers(&mut socket).await;
            assert!(!headers.contains("\r\nauthorization:"));
            socket
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .await
                .unwrap();
        });
        let result = fetch_subscription_inner(&url, Some("TestClient/1.0"), request_options(false))
            .await
            .unwrap();
        assert_eq!(result.content, "ok");
        server.await.unwrap();
    }

    #[test]
    fn rejects_non_http_schemes() {
        let failure = parse_target("file:///C:/secret.txt").unwrap_err();
        assert_eq!(failure.code(), "unsupported_scheme");
    }

    #[tokio::test]
    async fn fetches_plain_text_subscription() {
        let url = serve_once(b"vless://node@example.com:443", "text/plain").await;
        let result = fetch_subscription_inner(&url, Some("TestClient/1.0"), request_options(false))
            .await
            .unwrap();
        assert_eq!(result.content, "vless://node@example.com:443");
        assert_eq!(result.used_user_agent, "TestClient/1.0");
        assert_eq!(result.bytes, 28);
    }

    #[tokio::test]
    async fn rejects_a_response_over_the_configured_byte_limit() {
        let url = serve_once(b"12345", "text/plain").await;
        let budget = super::super::SubscriptionMemoryBudget::new(4);
        let failure = fetch_subscription_inner_with_budget(
            &url,
            Some("TestClient/1.0"),
            RequestOptions {
                max_bytes: 4,
                ..RequestOptions::default()
            },
            &budget,
        )
        .await
        .unwrap_err();
        assert_eq!(failure.code(), "response_too_large");
    }
}
