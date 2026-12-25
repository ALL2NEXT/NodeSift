mod process;
mod sing_box;

pub(crate) use process::CoreProcess;
use serde::Deserialize;

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[cfg_attr(test, derive(serde::Serialize))]
pub(crate) enum CoreKind {
    #[serde(rename = "sing-box")]
    SingBox,
}

impl CoreKind {
    fn name(self) -> &'static str {
        "sing-box"
    }

    fn executable(self) -> &'static str {
        "sing-box.exe"
    }
}
