//! 桌面端 Tauri SSH 命令桥接与持久化主机库（基于共享 `airhand-ssh` 纯 Rust 核心，支持随账号 / WebDAV 跨端同步）。

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use airhand_ssh::{SftpReq, SftpResp, SshConnectConfig, SshManager};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde::{Deserialize, Serialize};
use tauri::Emitter;
use tokio::sync::mpsc;

pub const MAX_SSH_HOSTS: usize = 100;

fn default_ssh_port() -> u16 {
    22
}

fn default_ssh_user() -> String {
    "root".to_string()
}

fn default_auth_type() -> String {
    "password".to_string()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredSshJump {
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default = "default_ssh_user")]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub private_key: String,
    #[serde(default)]
    pub passphrase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredSshHost {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    #[serde(default = "default_ssh_user")]
    pub username: String,
    #[serde(default = "default_auth_type")]
    pub auth_type: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub private_key: String,
    #[serde(default)]
    pub passphrase: String,
    #[serde(default)]
    pub jump: Option<StoredSshJump>,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default)]
    pub last_used: i64,
    #[serde(default)]
    pub updated_at: i64,
}

impl StoredSshHost {
    pub fn effective_ts(&self) -> i64 {
        self.updated_at.max(self.last_used)
    }

    pub fn endpoint_key(&self) -> String {
        format!(
            "{}@{}:{}",
            self.username.trim().to_ascii_lowercase(),
            self.host.trim().to_ascii_lowercase(),
            self.port
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SshHostsFile {
    #[serde(default)]
    pub hosts: Vec<StoredSshHost>,
    #[serde(default)]
    pub deleted: BTreeMap<String, i64>,
}

static HOSTS_IO_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));

fn hosts_path() -> Option<PathBuf> {
    let dir = dirs::config_dir()?;
    Some(dir.join("airhand").join("ssh_hosts.json"))
}

pub fn normalize_ssh_hosts(mut hosts: Vec<StoredSshHost>) -> Vec<StoredSshHost> {
    hosts.retain(|h| !h.id.trim().is_empty() && !h.host.trim().is_empty());
    for h in &mut hosts {
        h.host = h.host.trim().to_string();
        h.username = if h.username.trim().is_empty() {
            "root".to_string()
        } else {
            h.username.trim().to_string()
        };
        if h.port == 0 {
            h.port = 22;
        }
        if h.name.trim().is_empty() {
            h.name = format!("{}@{}", h.username, h.host);
        }
        h.group = h
            .group
            .as_deref()
            .map(str::trim)
            .filter(|g| !g.is_empty())
            .map(|g| g.chars().take(64).collect());
    }
    hosts.sort_by(|a, b| b.effective_ts().cmp(&a.effective_ts()));
    let mut seen_ids = std::collections::HashSet::new();
    hosts.retain(|h| seen_ids.insert(h.id.clone()));
    hosts.truncate(MAX_SSH_HOSTS);
    hosts
}

pub fn load_hosts_store() -> SshHostsFile {
    let _g = HOSTS_IO_LOCK.lock().ok();
    let Some(path) = hosts_path() else {
        return SshHostsFile::default();
    };
    let mut store = std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<SshHostsFile>(&s).ok())
        .unwrap_or_default();
    store.hosts = normalize_ssh_hosts(store.hosts);
    store
}

pub fn save_hosts_store(store: &SshHostsFile) -> anyhow::Result<()> {
    let _g = HOSTS_IO_LOCK.lock().ok();
    let Some(path) = hosts_path() else {
        return Ok(());
    };
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let clean = SshHostsFile {
        hosts: normalize_ssh_hosts(store.hosts.clone()),
        deleted: store.deleted.clone(),
    };
    let json = serde_json::to_string_pretty(&clean)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    if std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::remove_file(&path);
        std::fs::rename(&tmp, &path)?;
    }
    Ok(())
}

#[tauri::command]
pub fn ssh_list_hosts() -> Vec<StoredSshHost> {
    load_hosts_store().hosts
}

#[tauri::command]
pub fn ssh_save_host(mut host: StoredSshHost) -> Result<Vec<StoredSshHost>, String> {
    let mut store = load_hosts_store();
    let now = now_ms();
    if host.id.trim().is_empty() {
        host.id = format!("ssh-{now}");
    }
    host.updated_at = now.max(host.updated_at);
    if host.last_used <= 0 {
        host.last_used = now;
    }
    store.deleted.remove(&host.id);
    if let Some(existing) = store.hosts.iter_mut().find(|h| h.id == host.id) {
        *existing = host;
    } else {
        store.hosts.insert(0, host);
    }
    store.hosts = normalize_ssh_hosts(store.hosts);
    save_hosts_store(&store).map_err(|e| format!("{e:#}"))?;
    Ok(store.hosts)
}

#[tauri::command]
pub fn ssh_delete_host(id: String) -> Result<Vec<StoredSshHost>, String> {
    let mut store = load_hosts_store();
    let now = now_ms();
    store.hosts.retain(|h| h.id != id);
    if !id.trim().is_empty() {
        store.deleted.insert(id, now);
    }
    save_hosts_store(&store).map_err(|e| format!("{e:#}"))?;
    Ok(store.hosts)
}

#[tauri::command]
pub fn ssh_import_hosts(hosts: Vec<StoredSshHost>) -> Result<Vec<StoredSshHost>, String> {
    let mut store = load_hosts_store();
    let now = now_ms();
    for mut h in hosts {
        if h.id.trim().is_empty() || h.host.trim().is_empty() {
            continue;
        }
        if h.updated_at <= 0 {
            h.updated_at = h.last_used.max(now);
        }
        if let Some(&del_ts) = store.deleted.get(&h.id)
            && del_ts > h.effective_ts()
        {
            continue;
        }
        if let Some(existing) = store.hosts.iter_mut().find(|e| e.id == h.id) {
            if h.effective_ts() > existing.effective_ts() {
                *existing = h;
            }
        } else {
            store.hosts.push(h);
        }
    }
    store.hosts = normalize_ssh_hosts(store.hosts);
    save_hosts_store(&store).map_err(|e| format!("{e:#}"))?;
    Ok(store.hosts)
}

pub(crate) fn manager() -> &'static Arc<SshManager> {
    static MGR: LazyLock<Arc<SshManager>> = LazyLock::new(|| Arc::new(SshManager::new()));
    &MGR
}

#[tauri::command]
pub async fn ssh_connect(app: tauri::AppHandle, config: SshConnectConfig) -> Result<u64, String> {
    if !crate::account::is_authenticated_local() {
        return Err("authentication required".into());
    }
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sid = manager().connect(config, tx).await;
    tokio::spawn(async move {
        while let Some(ev) = rx.recv().await {
            let _ = app.emit("ssh-event", &ev);
        }
    });
    Ok(sid)
}

#[tauri::command]
pub async fn ssh_input(sid: u64, data: String) -> Result<bool, String> {
    let bytes = B64
        .decode(data.as_bytes())
        .map_err(|e| format!("invalid base64: {e}"))?;
    Ok(manager().send_input(sid, bytes).await)
}

#[tauri::command]
pub async fn ssh_resize(sid: u64, cols: u32, rows: u32) -> Result<bool, String> {
    Ok(manager().resize(sid, cols, rows).await)
}

#[tauri::command]
pub async fn ssh_close(sid: u64) -> Result<(), String> {
    manager().close(sid).await;
    Ok(())
}

#[tauri::command]
pub async fn ssh_sftp(sid: u64, req: SftpReq) -> Result<SftpResp, String> {
    Ok(manager().sftp_call(sid, req).await)
}

#[tauri::command]
pub async fn ssh_power(sid: u64, action: airhand_ssh::SshPowerAction) -> Result<(), String> {
    if !crate::account::is_authenticated_local() { return Err("Sign in before sending an SSH power request".into()); }
    manager().power(sid, action).await.map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn ssh_exec_quick(sid: u64, cmd: String) -> Result<String, String> {
    manager()
        .exec_quick(sid, &cmd)
        .await
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub fn ssh_classify_network(host: String) -> String {
    airhand_ssh::classify_network(&host).to_string()
}

#[tauri::command]
pub async fn ssh_discover_tailscale() -> Result<Vec<airhand_ssh::DiscoveredSshHost>, String> {
    #[cfg(target_os = "ios")]
    {
        let hosts = load_hosts_store().hosts;
        let mut hints = crate::webdav::cached_peer_direct_addrs();
        hints.extend(hosts.iter().map(|entry| entry.host.clone()));
        let (peers, _) = airhand_link::lan_discovery::discover_tailscale_peer_ips(&hints).await;
        let mut targets = std::collections::BTreeMap::new();
        for h in hosts {
            if airhand_ssh::classify_network(&h.host) == "tailscale" {
                targets.insert((h.host, h.port), h.name);
            }
        }
        for ip in peers {
            targets.entry((ip.to_string(), 22)).or_default();
        }
        let targets = targets.into_iter().map(|((host, port), name)| (host, name, String::new(), port)).collect();
        Ok(airhand_ssh::probe_ssh_targets(targets).await.into_iter().filter(|peer| peer.ssh_open).collect())
    }
    #[cfg(not(target_os = "ios"))]
    airhand_ssh::discover_tailscale_ssh()
        .await
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
pub async fn ssh_probe_targets(
    targets: Vec<(String, String, String, u16)>,
) -> Result<Vec<airhand_ssh::DiscoveredSshHost>, String> {
    Ok(airhand_ssh::probe_ssh_targets(targets).await)
}
