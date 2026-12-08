//! 桌面端 Tauri SSH 命令桥接（基于共享 `airhand-ssh` 纯 Rust 核心）。

use std::sync::{Arc, LazyLock};

use airhand_ssh::{SftpReq, SftpResp, SshConnectConfig, SshManager};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use tauri::Emitter;
use tokio::sync::mpsc;

fn manager() -> &'static Arc<SshManager> {
    static MGR: LazyLock<Arc<SshManager>> = LazyLock::new(|| Arc::new(SshManager::new()));
    &MGR
}

#[tauri::command]
pub async fn ssh_connect(app: tauri::AppHandle, config: SshConnectConfig) -> Result<u64, String> {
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
