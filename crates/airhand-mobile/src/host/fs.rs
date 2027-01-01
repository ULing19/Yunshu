//! 移动端被控文件系统浏览与读写（Android 共享存储 / iOS 应用文档目录）。
//!
//! 所有阻塞磁盘操作都在 `tokio::task::spawn_blocking` 中执行，解锁 PC↔Android、Android↔Android 等多向文件访问。

use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::Path;
use std::time::UNIX_EPOCH;

use airhand_proto::remote::{FS_MAX_CHUNK, FsEntry, FsReq, FsResp, FsRoot};

const MAX_LIST_ENTRIES: usize = 4000;

pub fn handle_fs(req: FsReq) -> FsResp {
    match req {
        FsReq::Roots => list_roots(),
        FsReq::List { path } => list_dir(&path),
        FsReq::Read { path, offset, len } => read_chunk(&path, offset, len),
        FsReq::Write {
            path,
            offset,
            data,
            truncate,
        } => write_chunk(&path, offset, &data, truncate),
        FsReq::Mkdir { path } => make_dir(&path),
        FsReq::Delete { path } => delete_path(&path),
        FsReq::Rename { from, to } => rename_path(&from, &to),
        FsReq::Snapshot { .. } => FsResp::Snapshot {
            data: Vec::new(),
            width: 0,
            height: 0,
            locked: false,
        },
    }
}

fn mtime_ms(meta: &fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
}

fn ctime_ms(meta: &fs::Metadata) -> Option<u64> {
    meta.created()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .filter(|&ms| ms > 0)
}

fn build_roots() -> (Vec<FsRoot>, String) {
    #[cfg(target_os = "android")]
    {
        let mut roots = Vec::new();
        let primary = "/storage/emulated/0";
        roots.push(FsRoot {
            label: "内部存储".into(),
            path: primary.into(),
            kind: "drive".into(),
        });
        if let Ok(rd) = fs::read_dir("/storage") {
            for item in rd.flatten() {
                let name = item.file_name().to_string_lossy().into_owned();
                if matches!(name.as_str(), "self" | "emulated" | "enc_emulated") {
                    continue;
                }
                let p = item.path();
                if p.is_dir() && fs::read_dir(&p).is_ok() {
                    roots.push(FsRoot {
                        label: name,
                        path: p.to_string_lossy().into_owned(),
                        kind: "drive".into(),
                    });
                }
            }
        }
        for (label, rel) in [
            ("Downloads", "Download"),
            ("DCIM", "DCIM"),
            ("Pictures", "Pictures"),
            ("Documents", "Documents"),
            ("Movies", "Movies"),
            ("Music", "Music"),
            ("Airhand", "Download/Airhand"),
            ("Yunshu", "Download/Yunshu"),
        ] {
            let full = format!("{primary}/{rel}");
            if Path::new(&full).is_dir() {
                roots.push(FsRoot {
                    label: label.into(),
                    path: full,
                    kind: "shortcut".into(),
                });
            }
        }
        (roots, primary.into())
    }
    #[cfg(target_os = "ios")]
    {
        let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
        let docs = format!("{}/Documents", home.trim_end_matches('/'));
        let yunshu = format!("{docs}/Yunshu");
        let mut roots = vec![FsRoot {
            label: "Documents".into(),
            path: docs.clone(),
            kind: "drive".into(),
        }];
        if Path::new(&yunshu).is_dir() {
            roots.push(FsRoot {
                label: "Yunshu".into(),
                path: yunshu,
                kind: "shortcut".into(),
            });
        }
        (roots, docs)
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let tmp = std::env::temp_dir().to_string_lossy().into_owned();
        (
            vec![FsRoot {
                label: "Temp".into(),
                path: tmp.clone(),
                kind: "drive".into(),
            }],
            tmp,
        )
    }
}

fn list_roots() -> FsResp {
    let (roots, home) = build_roots();
    FsResp::Roots {
        roots,
        home,
        sep: "/".into(),
    }
}

fn list_dir(raw_path: &str) -> FsResp {
    let path_str = raw_path.trim();
    if path_str.is_empty() {
        let (roots, _) = build_roots();
        let entries = roots
            .into_iter()
            .map(|r| FsEntry {
                name: r.label,
                path: r.path,
                is_dir: true,
                size: 0,
                mtime: None,
                ctime: None,
            })
            .collect();
        return FsResp::Listing {
            path: String::new(),
            parent: None,
            entries,
        };
    }

    let target = Path::new(path_str);
    let rd = match fs::read_dir(target) {
        Ok(r) => r,
        Err(e) => {
            #[cfg(target_os = "android")]
            if e.kind() == std::io::ErrorKind::PermissionDenied
                && path_str.starts_with("/storage/")
            {
                return FsResp::Err {
                    message: "PERMISSION_REQUIRED: 请在手机/平板上开启「所有文件访问权限」后重试"
                        .into(),
                };
            }
            return FsResp::Err {
                message: format!("{path_str}: {e}"),
            };
        }
    };

    let mut entries = Vec::new();
    for item in rd {
        if entries.len() >= MAX_LIST_ENTRIES {
            break;
        }
        let Ok(item) = item else {
            continue;
        };
        let p = item.path();
        let name = item.file_name().to_string_lossy().into_owned();
        let meta = fs::metadata(&p).ok();
        let ft = item.file_type().ok();
        let is_dir = meta
            .as_ref()
            .map(|m| m.is_dir())
            .or_else(|| ft.as_ref().map(|f| f.is_dir()))
            .unwrap_or(false);
        let size = if is_dir {
            0
        } else {
            meta.as_ref().map_or(0, |m| m.len())
        };
        entries.push(FsEntry {
            name,
            path: p.to_string_lossy().into_owned(),
            is_dir,
            size,
            mtime: meta.as_ref().and_then(mtime_ms),
            ctime: meta.as_ref().and_then(ctime_ms),
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    let parent = compute_parent(target);
    FsResp::Listing {
        path: path_str.into(),
        parent,
        entries,
    }
}

fn compute_parent(path: &Path) -> Option<String> {
    #[cfg(target_os = "android")]
    {
        if path == Path::new("/storage/emulated/0") {
            return Some(String::new());
        }
    }
    let p = path.parent()?;
    let s = p.to_string_lossy().into_owned();
    if s.is_empty() || s == path.to_string_lossy() {
        None
    } else {
        Some(s)
    }
}

fn read_chunk(path_str: &str, offset: u64, len: u32) -> FsResp {
    let want = (len as usize).clamp(1, FS_MAX_CHUNK);
    let mut file = match fs::File::open(path_str) {
        Ok(f) => f,
        Err(e) => {
            return FsResp::Err {
                message: format!("{path_str}: {e}"),
            };
        }
    };
    let total = file.metadata().map(|m| m.len()).unwrap_or(0);
    if offset >= total {
        return FsResp::Data {
            data: Vec::new(),
            offset,
            total,
            eof: true,
        };
    }
    if let Err(e) = file.seek(SeekFrom::Start(offset)) {
        return FsResp::Err {
            message: format!("seek failed: {e}"),
        };
    }
    let to_read = want.min((total - offset) as usize);
    let mut buf = vec![0u8; to_read];
    let mut filled = 0;
    while filled < to_read {
        match file.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => {
                return FsResp::Err {
                    message: format!("read failed: {e}"),
                };
            }
        }
    }
    buf.truncate(filled);
    let eof = offset + filled as u64 >= total || filled == 0;
    FsResp::Data {
        data: buf,
        offset,
        total,
        eof,
    }
}

fn write_chunk(path_str: &str, offset: u64, data: &[u8], truncate: bool) -> FsResp {
    if data.len() > FS_MAX_CHUNK {
        return FsResp::Err {
            message: "chunk exceeds maximum size".into(),
        };
    }
    let path = Path::new(path_str);
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
        && !parent.exists()
        && let Err(e) = fs::create_dir_all(parent)
    {
        return FsResp::Err {
            message: format!("create parent dir failed: {e}"),
        };
    }
    let mut file = match OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(truncate && offset == 0)
        .open(path)
    {
        Ok(f) => f,
        Err(e) => {
            return FsResp::Err {
                message: format!("{path_str}: {e}"),
            };
        }
    };
    if offset > 0
        && let Err(e) = file.seek(SeekFrom::Start(offset))
    {
        return FsResp::Err {
            message: format!("seek failed: {e}"),
        };
    }
    if let Err(e) = file.write_all(data) {
        return FsResp::Err {
            message: format!("write failed: {e}"),
        };
    }
    FsResp::Ok {
        written: data.len() as u64,
    }
}

fn make_dir(path_str: &str) -> FsResp {
    match fs::create_dir_all(path_str) {
        Ok(()) => FsResp::Ok { written: 0 },
        Err(e) => FsResp::Err {
            message: format!("{path_str}: {e}"),
        },
    }
}

fn delete_path(path_str: &str) -> FsResp {
    let p = Path::new(path_str);
    let res = match fs::symlink_metadata(p) {
        Ok(m) if m.is_dir() => fs::remove_dir_all(p),
        Ok(_) => fs::remove_file(p),
        Err(e) => Err(e),
    };
    match res {
        Ok(()) => FsResp::Ok { written: 0 },
        Err(e) => FsResp::Err {
            message: format!("{path_str}: {e}"),
        },
    }
}

fn rename_path(from: &str, to: &str) -> FsResp {
    match fs::rename(from, to) {
        Ok(()) => FsResp::Ok { written: 0 },
        Err(e) => FsResp::Err {
            message: format!("{e}"),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mobile_fs_roundtrip() {
        let dir = std::env::temp_dir().join(format!("airhand_mob_fs_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        assert!(matches!(
            handle_fs(FsReq::Mkdir {
                path: dir.to_string_lossy().into_owned(),
            }),
            FsResp::Ok { .. }
        ));
        let f = dir.join("note.txt").to_string_lossy().into_owned();
        assert!(matches!(
            handle_fs(FsReq::Write {
                path: f.clone(),
                offset: 0,
                data: b"yunshu ".to_vec(),
                truncate: true,
            }),
            FsResp::Ok { written: 7 }
        ));
        assert!(matches!(
            handle_fs(FsReq::Write {
                path: f.clone(),
                offset: 7,
                data: b"mobile".to_vec(),
                truncate: false,
            }),
            FsResp::Ok { written: 6 }
        ));
        match handle_fs(FsReq::Read {
            path: f.clone(),
            offset: 0,
            len: 32,
        }) {
            FsResp::Data {
                data, total, eof, ..
            } => {
                assert_eq!(data, b"yunshu mobile");
                assert_eq!(total, 13);
                assert!(eof);
            }
            other => panic!("unexpected: {other:?}"),
        }
        match handle_fs(FsReq::List {
            path: dir.to_string_lossy().into_owned(),
        }) {
            FsResp::Listing { entries, .. } => {
                assert_eq!(entries.len(), 1);
                assert_eq!(entries[0].name, "note.txt");
            }
            other => panic!("unexpected: {other:?}"),
        }
        let renamed = dir.join("note2.txt").to_string_lossy().into_owned();
        assert!(matches!(
            handle_fs(FsReq::Rename {
                from: f,
                to: renamed,
            }),
            FsResp::Ok { .. }
        ));
        assert!(matches!(
            handle_fs(FsReq::Delete {
                path: dir.to_string_lossy().into_owned(),
            }),
            FsResp::Ok { .. }
        ));
    }
}
