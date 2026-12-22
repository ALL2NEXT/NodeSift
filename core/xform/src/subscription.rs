use crate::{DiagnosticCode as Code, Error, Stage};

/// Values of the Subscription-Userinfo HTTP response header. Byte counters and
/// the Unix expiration timestamp are optional. Zero is preserved verbatim.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SubscriptionInfo {
    pub upload: Option<u64>,
    pub download: Option<u64>,
    pub total: Option<u64>,
    pub expire: Option<u64>,
}

impl SubscriptionInfo {
    pub fn parse(header: &str) -> Result<Self, Error> {
        let invalid = || Error::new(Code::InvalidField, Stage::Parse);
        if header.len() > 8192 {
            return Err(Error::new(Code::ResourceLimit, Stage::Parse));
        }
        if header.contains(['\r', '\n']) {
            return Err(invalid());
        }
        let mut info = Self::default();
        for pair in header.split(';').map(str::trim).filter(|p| !p.is_empty()) {
            let (key, value) = pair.split_once('=').ok_or_else(invalid)?;
            let slot = match key.trim().to_ascii_lowercase().as_str() {
                "upload" => &mut info.upload,
                "download" => &mut info.download,
                "total" => &mut info.total,
                "expire" => &mut info.expire,
                "" => return Err(invalid()),
                _ => continue,
            };
            let value = value.trim();
            if slot.is_some() || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(invalid());
            }
            *slot = Some(value.parse().map_err(|_| invalid())?);
        }
        if info == Self::default() {
            return Err(invalid());
        }
        Ok(info)
    }

    pub fn remaining_bytes(&self) -> Option<u64> {
        Some(
            self.total?
                .saturating_sub(self.upload?)
                .saturating_sub(self.download?),
        )
    }
}
