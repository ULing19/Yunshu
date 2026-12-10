use airhand_link::console::UnlockVaultRequest;
use airhand_proto::session::UnlockSecret;
use anyhow::{Result, ensure};
use sha2::{Digest, Sha256};

#[tauri::command]
pub async fn saved_device_unlock(
    code: String,
    host_key: String,
    change: bool,
    password: Option<UnlockSecret>,
) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let host_key = host_key.to_ascii_lowercase();
        let allowed = crate::devices::load().iter().any(|device| {
            device.code == code
                && device.host_key.as_ref().is_some_and(|key| key.eq_ignore_ascii_case(&host_key))
                && {
                    let os = device.os.to_ascii_lowercase();
                    os.starts_with("win") || os.contains("mac") || os.contains("darwin")
                }
        });
        ensure!(allowed, "saved device identity is unavailable");
        let configured = change && password.is_some();
        let request = match (change, password) {
            (true, Some(secret)) => UnlockVaultRequest::Save(secret),
            (true, None) => UnlockVaultRequest::Forget,
            (false, _) => UnlockVaultRequest::Read,
        };
        access(&host_key, request).map(|value| configured || value.is_some())
    })
    .await
    .map_err(|_| "credential store unavailable".to_owned())?
    .map_err(|error| error.to_string())
}

pub fn access(host_key: &str, request: UnlockVaultRequest) -> Result<Option<UnlockSecret>> {
    ensure!(crate::account::is_authenticated_local(), "login required");
    ensure!(
        airhand_link::secure::unhex32(host_key).is_some(),
        "invalid authenticated host key"
    );
    let owner = if crate::config::auth_required() {
        crate::account::load_session()
            .ok_or_else(|| anyhow::anyhow!("login required"))?
            .user_id
    } else {
        "local".to_owned()
    };
    let key = format!(
        "Yunshu/RemoteUnlock/{:x}/{host_key}",
        Sha256::digest(owner.as_bytes())
    );
    if let UnlockVaultRequest::Save(secret) = &request {
        ensure!(
            !secret.0.is_empty()
                && secret.0.len() <= 512
                && !secret.0.chars().any(char::is_control),
            "invalid password"
        );
    }
    platform(&key, request)
}

#[cfg(windows)]
fn platform(key: &str, request: UnlockVaultRequest) -> Result<Option<UnlockSecret>> {
    use windows::Win32::Foundation::ERROR_NOT_FOUND;
    use windows::Win32::Security::Credentials::*;
    use windows::core::{HRESULT, PCWSTR, PWSTR};
    let mut name: Vec<u16> = key.encode_utf16().chain(Some(0)).collect();
    let missing = HRESULT::from_win32(ERROR_NOT_FOUND.0);
    match request {
        UnlockVaultRequest::Read => unsafe {
            let mut entry = std::ptr::null_mut();
            match CredReadW(PCWSTR(name.as_ptr()), CRED_TYPE_GENERIC, None, &mut entry) {
                Err(error) if error.code() == missing => return Ok(None),
                other => other?,
            }
            let credential = &*entry;
            let result =
                if credential.CredentialBlob.is_null() || credential.CredentialBlobSize == 0 {
                    None
                } else {
                    let bytes = std::slice::from_raw_parts(
                        credential.CredentialBlob,
                        credential.CredentialBlobSize as usize,
                    );
                    std::str::from_utf8(bytes)
                        .ok()
                        .map(|text| UnlockSecret(text.to_owned()))
                };
            CredFree(entry.cast());
            Ok(result)
        },
        UnlockVaultRequest::Save(mut secret) => {
            let entry = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: PWSTR(name.as_mut_ptr()),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                CredentialBlob: secret.0.as_mut_ptr(),
                CredentialBlobSize: secret.0.len() as u32,
                ..Default::default()
            };
            unsafe { CredWriteW(&entry, 0)? };
            Ok(None)
        }
        UnlockVaultRequest::Forget => {
            match unsafe { CredDeleteW(PCWSTR(name.as_ptr()), CRED_TYPE_GENERIC, None) } {
                Err(error) if error.code() == missing => {}
                other => other?,
            }
            Ok(None)
        }
    }
}

#[cfg(target_os = "macos")]
fn platform(key: &str, request: UnlockVaultRequest) -> Result<Option<UnlockSecret>> {
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };
    const SERVICE: &str = "app.airhand.client.remote-unlock";
    const ITEM_NOT_FOUND: i32 = -25300;
    match request {
        UnlockVaultRequest::Read => match get_generic_password(SERVICE, key) {
            Ok(bytes) => Ok(Some(UnlockSecret(String::from_utf8(bytes)?))),
            Err(error) if error.code() == ITEM_NOT_FOUND => Ok(None),
            Err(error) => Err(error.into()),
        },
        UnlockVaultRequest::Save(secret) => {
            set_generic_password(SERVICE, key, secret.0.as_bytes())?;
            Ok(None)
        }
        UnlockVaultRequest::Forget => match delete_generic_password(SERVICE, key) {
            Ok(_) => Ok(None),
            Err(error) if error.code() == ITEM_NOT_FOUND => Ok(None),
            Err(error) => Err(error.into()),
        },
    }
}
