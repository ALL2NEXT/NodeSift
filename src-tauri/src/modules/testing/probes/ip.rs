use super::address::cdn_provider;
use std::collections::BTreeSet;
use std::net::IpAddr;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::modules::testing) enum IpFamily {
    V4,
    V6,
}

impl IpFamily {
    pub(super) fn matches(self, address: IpAddr) -> bool {
        matches!(
            (self, address),
            (Self::V4, IpAddr::V4(_)) | (Self::V6, IpAddr::V6(_))
        )
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::V4 => "IPv4",
            Self::V6 => "IPv6",
        }
    }

    pub(super) fn record_type(self) -> &'static str {
        match self {
            Self::V4 => "A",
            Self::V6 => "AAAA",
        }
    }
}

pub(super) fn normalize_addresses<I>(values: I, family: IpFamily) -> Vec<String>
where
    I: IntoIterator<Item = String>,
{
    let mut addresses = BTreeSet::new();
    for value in values {
        if let Ok(address) = value.trim().parse::<IpAddr>()
            && family.matches(address)
        {
            addresses.insert(address);
        }
    }
    addresses
        .into_iter()
        .map(|address| address.to_string())
        .collect()
}

pub(super) fn split_addresses<I>(values: I) -> (Vec<String>, Vec<String>)
where
    I: IntoIterator<Item = String>,
{
    let mut ipv4 = BTreeSet::new();
    let mut ipv6 = BTreeSet::new();
    for value in values {
        if let Ok(address) = value.trim().parse::<IpAddr>() {
            match address {
                IpAddr::V4(_) => {
                    ipv4.insert(address);
                }
                IpAddr::V6(_) => {
                    ipv6.insert(address);
                }
            }
        }
    }
    (
        ipv4.into_iter()
            .map(|address| address.to_string())
            .collect(),
        ipv6.into_iter()
            .map(|address| address.to_string())
            .collect(),
    )
}

pub(super) fn merge_addresses(addresses: &mut Vec<String>, value: &str, family: IpFamily) -> bool {
    let Ok(address) = value.trim().parse::<IpAddr>() else {
        return false;
    };
    if !family.matches(address) {
        return false;
    }
    let mut merged: BTreeSet<IpAddr> = addresses
        .iter()
        .filter_map(|value| value.parse::<IpAddr>().ok())
        .collect();
    if !merged.insert(address) {
        return true;
    }
    addresses.clear();
    addresses.extend(merged.into_iter().map(|address| address.to_string()));
    true
}

pub(super) fn cdn_provider_from_observations(ipv4: &[String], ipv6: &[String]) -> Option<String> {
    ipv4.iter()
        .chain(ipv6.iter())
        .filter_map(|value| value.parse::<IpAddr>().ok())
        .find_map(cdn_provider)
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_canonicalized_deduplicated_and_split_by_family() {
        let (ipv4, ipv6) = split_addresses([
            " 203.0.113.2 ".to_string(),
            "203.0.113.1".to_string(),
            "203.0.113.1".to_string(),
            "2001:0db8:0:0::1".to_string(),
            "2001:db8::1".to_string(),
            "not-an-ip".to_string(),
        ]);
        assert_eq!(ipv4, vec!["203.0.113.1", "203.0.113.2"]);
        assert_eq!(ipv6, vec!["2001:db8::1"]);
        assert_eq!(
            normalize_addresses(["::ffff:192.0.2.1".to_string()], IpFamily::V6),
            vec!["::ffff:192.0.2.1"]
        );
        assert!(normalize_addresses(["192.0.2.1".to_string()], IpFamily::V6).is_empty());
    }

    #[test]
    fn merge_supplement_respects_family_and_deduplicates() {
        let mut ipv4 = vec!["203.0.113.1".to_string()];
        assert!(merge_addresses(&mut ipv4, "203.0.113.2", IpFamily::V4));
        assert!(merge_addresses(&mut ipv4, "203.0.113.2", IpFamily::V4));
        assert!(!merge_addresses(&mut ipv4, "2001:db8::1", IpFamily::V4));
        assert_eq!(ipv4, vec!["203.0.113.1", "203.0.113.2"]);
    }
}
