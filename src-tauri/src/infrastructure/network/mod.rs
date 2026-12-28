use crate::shared::cancellation::SharedMemoryBudget;
use reqwest::{Client, Response, redirect::Policy};
use std::{
    io,
    net::{IpAddr, SocketAddr},
    time::Duration,
};
use tokio::sync::OwnedSemaphorePermit;
use url::Url;

pub(crate) async fn resolve_addresses(host: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return Ok(vec![SocketAddr::new(ip, port)]);
    }
    Ok(tokio::net::lookup_host((host, port)).await?.collect())
}

pub(crate) fn pinned_client(
    url: &Url,
    addresses: &[SocketAddr],
    connect_timeout: Duration,
    request_timeout: Duration,
    skip_certificate_verification: bool,
) -> Result<Client, reqwest::Error> {
    let mut builder = Client::builder()
        .connect_timeout(connect_timeout)
        .timeout(request_timeout)
        .redirect(Policy::none());
    if let Some(domain) = url.domain() {
        builder = builder.resolve_to_addrs(domain, addresses);
    }
    if skip_certificate_verification {
        builder = builder
            .danger_accept_invalid_certs(true)
            .danger_accept_invalid_hostnames(true);
    }
    builder.build()
}

pub(crate) enum ReadBodyError {
    Network(reqwest::Error),
    TooLarge,
    BudgetUnavailable,
}

pub(crate) struct LimitedBody {
    bytes: Vec<u8>,
    _permits: Vec<OwnedSemaphorePermit>,
}

impl LimitedBody {
    pub(crate) fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    pub(crate) fn len(&self) -> usize {
        self.bytes.len()
    }

    pub(crate) fn bytes(&self) -> &[u8] {
        &self.bytes
    }
}

impl From<reqwest::Error> for ReadBodyError {
    fn from(error: reqwest::Error) -> Self {
        Self::Network(error)
    }
}

pub(crate) async fn read_body(
    mut response: Response,
    max_bytes: usize,
    budget: &SharedMemoryBudget,
) -> Result<LimitedBody, ReadBodyError> {
    if response
        .content_length()
        .is_some_and(|length| length > max_bytes as u64)
    {
        return Err(ReadBodyError::TooLarge);
    }
    let mut body = Vec::new();
    let mut permits = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        let next_length = body
            .len()
            .checked_add(chunk.len())
            .ok_or(ReadBodyError::TooLarge)?;
        if next_length > max_bytes {
            return Err(ReadBodyError::TooLarge);
        }
        permits.push(
            budget
                .acquire(chunk.len())
                .await
                .map_err(|_| ReadBodyError::BudgetUnavailable)?,
        );
        body.extend_from_slice(&chunk);
    }
    Ok(LimitedBody {
        bytes: body,
        _permits: permits,
    })
}
