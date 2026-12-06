//! 发行版默认地址与锁定策略（公开版保持空默认且完全可改；私有仓库仅覆盖本文件或通过构建环境变量配置，合并上游零冲突）。

pub const EDITION_SERVER: &str = "";
pub const EDITION_SERVER_FP: &str = "";
pub const EDITION_SCANDROP_URL: &str = "";
pub const EDITION_LOCK_SERVERS: bool = false;
pub const EDITION_UPDATE_REPO: &str = "learning-kai/airhand";
pub const EDITION_UPDATE_TOKEN: &str = "";
