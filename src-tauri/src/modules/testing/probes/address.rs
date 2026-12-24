use ipnet::IpNet;
use std::net::IpAddr;

// 入口/出口检测使用 CDN 网段分类，并在结果中标注提供商。
const CDN_NETS: &[(&str, &str)] = &[
    ("Cloudflare", "103.21.244.0/22"),
    ("Cloudflare", "103.22.200.0/22"),
    ("Cloudflare", "103.31.4.0/22"),
    ("Cloudflare", "104.16.0.0/13"),
    ("Cloudflare", "104.24.0.0/14"),
    ("Cloudflare", "108.162.192.0/18"),
    ("Cloudflare", "131.0.72.0/22"),
    ("Cloudflare", "141.101.64.0/18"),
    ("Cloudflare", "162.158.0.0/15"),
    ("Cloudflare", "172.64.0.0/13"),
    ("Cloudflare", "173.245.48.0/20"),
    ("Cloudflare", "188.114.96.0/20"),
    ("Cloudflare", "190.93.240.0/20"),
    ("Cloudflare", "197.234.240.0/22"),
    ("Cloudflare", "198.41.128.0/17"),
    ("Cloudflare", "2400:cb00::/32"),
    ("Cloudflare", "2606:4700::/32"),
    ("Cloudflare", "2803:f800::/32"),
    ("Cloudflare", "2405:b500::/32"),
    ("Cloudflare", "2405:8100::/32"),
    ("Cloudflare", "2a06:98c0::/29"),
    ("Cloudflare", "2c0f:f248::/32"),
    ("CloudFront", "13.32.0.0/15"),
    ("CloudFront", "13.224.0.0/14"),
    ("CloudFront", "52.84.0.0/15"),
    ("CloudFront", "54.182.0.0/16"),
    ("CloudFront", "54.192.0.0/16"),
    ("CloudFront", "54.230.0.0/16"),
    ("CloudFront", "99.84.0.0/16"),
    ("Fastly", "151.101.0.0/16"),
    ("Fastly", "199.232.0.0/16"),
    ("Gcore", "92.223.0.0/17"),
    ("Gcore", "95.85.0.0/16"),
];

pub(super) fn cdn_provider(ip: IpAddr) -> Option<&'static str> {
    CDN_NETS.iter().find_map(|(provider, cidr)| {
        cidr.parse::<IpNet>()
            .ok()
            .and_then(|network| network.contains(&ip).then_some(*provider))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cdn_ranges_cover_ipv4_and_ipv6() {
        assert_eq!(
            cdn_provider("104.16.0.1".parse().unwrap()),
            Some("Cloudflare")
        );
        assert_eq!(
            cdn_provider("2606:4700::1111".parse().unwrap()),
            Some("Cloudflare")
        );
        assert_eq!(cdn_provider("8.8.8.8".parse().unwrap()), None);
    }
}
