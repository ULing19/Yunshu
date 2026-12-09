use super::*;
use std::io::Write;

pub(super) fn current_host_code_str(_: &AppState) -> Option<String> {
    None
}

pub(super) fn activate_authenticated_services(app: &AppHandle) {
    if !account::is_authenticated_local() {
        return;
    }
    let state = app.state::<AppState>();
    let mut services = state.services.lock().unwrap();
    if services.controller.is_none() {
        let (identity, key) = config::controller_identity();
        if let Some(key) = key {
            save_controller_key(&services, key);
        }
        services.controller = Some(identity);
    }
    drop(services);
    let _ = app.emit_to(CONSOLE, "auth-changed", account::load_state());
}

pub(super) fn deactivate_authenticated_services(app: &AppHandle, auth: &account::AccountState) {
    let state = app.state::<AppState>();
    state.services.lock().unwrap().controller = None;
    state.server_gen.send_modify(|g| *g = g.wrapping_add(1));
    tauri::async_runtime::spawn(ssh::manager().close_all());
    let _ = app.emit_to(CONSOLE, "auth-changed", auth);
}

// Files.app exposes this app's Documents directory. Commit a complete download
// under a fresh name, even when two sessions receive the same filename.
#[tauri::command]
async fn save_download(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let name = request
        .headers()
        .get("x-filename")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.decode(s).ok()
        })
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .ok_or("invalid filename")?;
    if !airhand_proto::files::valid_name(&name) {
        return Err("invalid filename".into());
    }
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected file contents".into());
    };
    let data = bytes.clone();
    let dir = app.path().document_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || -> std::io::Result<()> {
        std::fs::create_dir_all(&dir)?;
        let mut staged = tempfile::NamedTempFile::new_in(&dir)?;
        staged.write_all(&data)?;
        let path = std::path::Path::new(&name);
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let extension = path
            .extension()
            .map(|s| format!(".{}", s.to_string_lossy()))
            .unwrap_or_default();
        for i in 0u32.. {
            let candidate = if i == 0 {
                name.clone()
            } else {
                format!("{stem} ({i}){extension}")
            };
            match staged.persist_noclobber(dir.join(candidate)) {
                Ok(_) => return Ok(()),
                Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => staged = e.file,
                Err(e) => return Err(e.error),
            }
        }
        Err(std::io::Error::other("too many duplicate files"))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::mobile_entry_point]
pub fn run() {
    init_logging();
    let hub = status::new_hub();
    hub.send_modify(|s| s.mode = Mode::Controller);
    tauri::Builder::default()
        .manage(AppState {
            hub,
            services: Mutex::default(),
            console: Default::default(),
            server_gen: tokio::sync::watch::Sender::new(0),
        })
        .setup(|app| {
            config::ensure_file()?;
            activate_authenticated_services(app.handle());
            if config::auth_required() {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        if account::is_authenticated_local() {
                            auth_verify(handle.clone()).await;
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    }
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            console_url,
            set_language,
            devices_load,
            devices_save,
            save_server,
            save_servers,
            parse_server_invite,
            format_server_invite,
            render_invite_qr_svg,
            peer_direct_hints,
            auth_state,
            auth_verify,
            auth_captcha_challenge,
            auth_captcha_verify,
            auth_send_sms,
            auth_verify_sms,
            auth_login_password,
            auth_reset_password,
            auth_set_password,
            auth_qr_create,
            auth_qr_poll,
            auth_sessions,
            auth_revoke_session,
            auth_revoke_other_sessions,
            auth_logout,
            webdav_load_config,
            webdav_save_config,
            webdav_test,
            webdav_backup,
            webdav_restore,
            webdav_sync,
            ssh::ssh_connect,
            ssh::ssh_input,
            ssh::ssh_resize,
            ssh::ssh_close,
            ssh::ssh_sftp,
            ssh::ssh_exec_quick,
            ssh::ssh_classify_network,
            ssh::ssh_discover_tailscale,
            ssh::ssh_probe_targets,
            ssh::ssh_list_hosts,
            ssh::ssh_save_host,
            ssh::ssh_delete_host,
            ssh::ssh_import_hosts,
            save_download,
        ])
        .run(tauri::generate_context!())
        .expect("start Airhand controller");
}
