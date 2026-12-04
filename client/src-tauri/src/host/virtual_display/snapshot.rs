//! 显示拓扑事务快照（T5）：在开启防窥、添加虚拟屏或改分辨率之前，将当前物理显示器完整拓扑落盘，
//! 确保进程崩溃、panic、断线超时、控制端被杀或服务重启后都能幂等、有序地恢复物理主屏与分辨率。
//!
//! 固定恢复顺序（见 [`run_restore_transaction`]）：
//! 1. 优先按持久化快照恢复物理主屏与多屏布局；失败则尝试系统数据库，再兜底 `EXTEND` / `CLONE`；
//! 2. 验证至少一块物理显示器已 active；
//! 3. 移除/停用虚拟显示器，并二次校验物理屏仍在桌面；
//! 4. 关闭防窥 curtain / 放开本机键鼠阻塞并删除快照文件。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};

pub const SNAPSHOT_VERSION: u32 = 1;
pub const SNAPSHOT_FILE: &str = "topology_snapshot.json";

/// 单块物理显示器的持久化拓扑描述
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedDisplay {
    pub adapter_luid_high: i32,
    pub adapter_luid_low: u32,
    pub source_id: u32,
    pub target_id: u32,
    /// 跨重启稳定的显示器设备实例 ID（如 `DISPLAY\XMI27B3\...`）
    #[serde(default)]
    pub monitor_instance: Option<String>,
    /// GDI 设备名（如 `\\.\DISPLAY1`）
    #[serde(default)]
    pub gdi_name: Option<String>,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub hz_num: u32,
    pub hz_den: u32,
    pub primary: bool,
    pub rotation: u32,
    pub scaling: u32,
    pub pixel_format: u32,
}

/// 切换显示拓扑前落盘的事务快照
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TopologySnapshot {
    pub version: u32,
    pub created_unix_s: u64,
    /// 快照建立时是否计划/已启用防窥 curtain（键鼠阻塞/黑屏）
    pub curtain_active: bool,
    /// 原始物理主屏的设备实例 ID 或 GDI 名称
    #[serde(default)]
    pub primary_id: Option<String>,
    /// 原始处于激活状态的物理显示器列表（主屏排在前面或 `x == 0 && y == 0`）
    pub displays: Vec<SavedDisplay>,
}

impl TopologySnapshot {
    pub fn new(displays: Vec<SavedDisplay>, curtain_active: bool) -> Self {
        let primary_id = displays
            .iter()
            .find(|d| d.primary)
            .and_then(|d| d.monitor_instance.clone().or_else(|| d.gdi_name.clone()));
        let created_unix_s = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        Self {
            version: SNAPSHOT_VERSION,
            created_unix_s,
            curtain_active,
            primary_id,
            displays,
        }
    }
}

/// 默认快照落盘路径
pub fn default_path() -> PathBuf {
    #[cfg(windows)]
    {
        super::device::settings_dir().join(SNAPSHOT_FILE)
    }
    #[cfg(not(windows))]
    {
        std::env::temp_dir().join("airhand").join(SNAPSHOT_FILE)
    }
}

/// 仅在尚无残留快照时原子落盘（避免在已隔离状态下重复写入覆盖掉真实的物理拓扑）。
/// 返回 `Ok(true)` 表示新写入，`Ok(false)` 表示已有有效快照而保留原快照。
pub fn save_if_absent(path: &Path, snapshot: &TopologySnapshot) -> Result<bool> {
    if path.exists() && load(path).is_some() {
        return Ok(false);
    }
    save_atomic(path, snapshot)?;
    Ok(true)
}

/// 原子写盘（写入同目录 `.tmp` → `sync_all` → `rename` 替换）
pub fn save_atomic(path: &Path, snapshot: &TopologySnapshot) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .with_context(|| format!("create snapshot dir {}", parent.display()))?;
    }
    let bytes = serde_json::to_vec_pretty(snapshot).context("serialize topology snapshot")?;
    let tmp = path.with_extension("json.tmp");
    {
        let mut f = fs::File::create(&tmp)
            .with_context(|| format!("create temp snapshot {}", tmp.display()))?;
        f.write_all(&bytes)
            .with_context(|| format!("write temp snapshot {}", tmp.display()))?;
        f.sync_all()
            .with_context(|| format!("sync temp snapshot {}", tmp.display()))?;
    }
    // Windows 上 rename 目标已存在时先删后移或直接覆盖
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).with_context(|| {
        format!(
            "rename temp snapshot {} -> {}",
            tmp.display(),
            path.display()
        )
    })?;
    Ok(())
}

/// 读取持久化快照；不存在或损坏时返回 `None`
pub fn load(path: &Path) -> Option<TopologySnapshot> {
    let data = fs::read(path).ok()?;
    let snap: TopologySnapshot = serde_json::from_slice(&data).ok()?;
    if snap.version != SNAPSHOT_VERSION {
        return None;
    }
    Some(snap)
}

/// 是否存在未清理的拓扑快照
pub fn exists(path: &Path) -> bool {
    path.exists()
}

/// 幂等删除快照文件
pub fn remove(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e).with_context(|| format!("remove snapshot {}", path.display())),
    }
}

/// 恢复事务所需的抽象操作（便于真实 Windows API 调用与纯单元测试共用同一事务状态机）
pub trait RestoreOps {
    /// 是否有已连接的物理显示器
    fn has_connected_physical(&self) -> Result<bool>;
    /// 当前是否至少有一块物理显示器处于 active 状态
    fn is_physical_active(&self) -> Result<bool>;
    /// 按落盘快照恢复物理主屏与多屏布局
    fn apply_snapshot(&mut self, snap: &TopologySnapshot) -> Result<()>;
    /// 按系统保存的显示数据库恢复（`SDC_USE_DATABASE_CURRENT`）
    fn apply_system_database(&mut self) -> Result<()>;
    /// 兜底 1：`SDC_TOPOLOGY_EXTEND` 强制点亮所有已连接物理屏
    fn apply_extend_fallback(&mut self) -> Result<()>;
    /// 兜底 2：`SDC_TOPOLOGY_CLONE` 强制点亮所有已连接物理屏
    fn apply_clone_fallback(&mut self) -> Result<()>;
    /// 虚拟显示器当前是否启用
    fn is_virtual_enabled(&self) -> Result<bool>;
    /// 移除/停用虚拟显示器
    fn disable_virtual(&mut self) -> Result<()>;
    /// 关闭防窥 curtain（释放键鼠阻塞/恢复 gamma/黑窗）
    fn close_curtain(&mut self);
    /// 清除隔离标记（如注册表 `Isolated = 0`）
    fn clear_isolated_flag(&mut self) -> Result<()>;
}

/// 统一、幂等、固定顺序的显示拓扑恢复事务（T5 核心）。
///
/// 固定顺序：
/// 1. 恢复物理主屏/保存布局（快照 → 系统数据库 → EXTEND → CLONE 兜底）
/// 2. 验证物理屏 active（若存在已连接物理屏）
/// 3. 移除/停用虚拟屏，并在移除后二次校验物理屏仍 active（防止移除虚拟屏时 Windows 再次黑屏）
/// 4. 关闭 curtain、清除隔离标记并删除快照文件
pub fn run_restore_transaction(ops: &mut impl RestoreOps, snapshot_path: &Path) -> Result<()> {
    let snap = load(snapshot_path);
    let has_phys = ops.has_connected_physical()?;

    let ensure_physical_active = |ops: &mut dyn RestoreOps| -> Result<()> {
        if let Some(ref s) = snap
            && !s.displays.is_empty()
            && ops.apply_snapshot(s).is_ok()
            && ops.is_physical_active().unwrap_or(false)
        {
            return Ok(());
        }
        if ops.apply_system_database().is_ok() && ops.is_physical_active().unwrap_or(false) {
            return Ok(());
        }
        if ops.apply_extend_fallback().is_ok() && ops.is_physical_active().unwrap_or(false) {
            return Ok(());
        }
        if ops.apply_clone_fallback().is_ok() && ops.is_physical_active().unwrap_or(false) {
            return Ok(());
        }
        anyhow::ensure!(
            ops.is_physical_active()?,
            "physical display did not become active after snapshot, database, extend, and clone fallbacks"
        );
        Ok(())
    };

    // 1 & 2: 先恢复物理主屏并验证物理屏 active（仅在有物理屏连接时）
    if has_phys {
        ensure_physical_active(ops)?;
    }

    // 3: 移除虚拟屏
    if ops.is_virtual_enabled()? {
        ops.disable_virtual()?;
        // 移除虚拟屏后二次确认物理屏仍在桌面，避免设备卸载导致主屏掉线
        if ops.has_connected_physical()? && !ops.is_physical_active()? {
            ensure_physical_active(ops)?;
        }
    }

    // 4: 关闭 curtain、清隔离标记并清理快照
    ops.close_curtain();
    if has_phys || !ops.is_virtual_enabled().unwrap_or(false) {
        let _ = ops.clear_isolated_flag();
        remove(snapshot_path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::bail;

    struct MockOps {
        log: Vec<&'static str>,
        connected_phys: bool,
        phys_active: bool,
        virt_enabled: bool,
        snap_ok: bool,
        db_ok: bool,
        extend_ok: bool,
        clone_ok: bool,
        drop_phys_on_disable: bool,
    }

    impl Default for MockOps {
        fn default() -> Self {
            Self {
                log: Vec::new(),
                connected_phys: true,
                phys_active: false,
                virt_enabled: true,
                snap_ok: true,
                db_ok: true,
                extend_ok: true,
                clone_ok: true,
                drop_phys_on_disable: false,
            }
        }
    }

    impl RestoreOps for MockOps {
        fn has_connected_physical(&self) -> Result<bool> {
            Ok(self.connected_phys)
        }
        fn is_physical_active(&self) -> Result<bool> {
            Ok(self.phys_active)
        }
        fn apply_snapshot(&mut self, _snap: &TopologySnapshot) -> Result<()> {
            self.log.push("apply_snapshot");
            if self.snap_ok {
                self.phys_active = true;
                Ok(())
            } else {
                bail!("snapshot failed")
            }
        }
        fn apply_system_database(&mut self) -> Result<()> {
            self.log.push("apply_db");
            if self.db_ok {
                self.phys_active = true;
                Ok(())
            } else {
                bail!("db failed")
            }
        }
        fn apply_extend_fallback(&mut self) -> Result<()> {
            self.log.push("apply_extend");
            if self.extend_ok {
                self.phys_active = true;
                Ok(())
            } else {
                bail!("extend failed")
            }
        }
        fn apply_clone_fallback(&mut self) -> Result<()> {
            self.log.push("apply_clone");
            if self.clone_ok {
                self.phys_active = true;
                Ok(())
            } else {
                bail!("clone failed")
            }
        }
        fn is_virtual_enabled(&self) -> Result<bool> {
            Ok(self.virt_enabled)
        }
        fn disable_virtual(&mut self) -> Result<()> {
            self.log.push("disable_virtual");
            self.virt_enabled = false;
            if self.drop_phys_on_disable {
                self.phys_active = false;
            }
            Ok(())
        }
        fn close_curtain(&mut self) {
            self.log.push("close_curtain");
        }
        fn clear_isolated_flag(&mut self) -> Result<()> {
            self.log.push("clear_isolated");
            Ok(())
        }
    }

    fn sample_snapshot() -> TopologySnapshot {
        TopologySnapshot::new(
            vec![SavedDisplay {
                adapter_luid_high: 0,
                adapter_luid_low: 1234,
                source_id: 0,
                target_id: 1,
                monitor_instance: Some(r"DISPLAY\DEL41A0\5&1234".into()),
                gdi_name: Some(r"\\.\DISPLAY1".into()),
                width: 2560,
                height: 1440,
                x: 0,
                y: 0,
                hz_num: 144_000,
                hz_den: 1000,
                primary: true,
                rotation: 1,
                scaling: 1,
                pixel_format: 4,
            }],
            true,
        )
    }

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "airhand_t5_{name}_{}.json",
            std::process::id()
        ))
    }

    #[test]
    fn snapshot_persistence_never_clobbers_original_topology() {
        let p = temp_path("persist");
        let _ = remove(&p);
        let original = sample_snapshot();
        assert!(save_if_absent(&p, &original).unwrap());
        let modified = TopologySnapshot::new(vec![], false);
        // 第二次写入（模拟已隔离状态下重入）必须保留原始快照
        assert!(!save_if_absent(&p, &modified).unwrap());
        assert_eq!(load(&p).unwrap(), original);
        remove(&p).unwrap();
        assert!(load(&p).is_none());
        // 幂等删除
        remove(&p).unwrap();
    }

    #[test]
    fn restore_order_is_physical_then_virtual_then_curtain_and_is_idempotent() {
        let p = temp_path("order");
        let _ = remove(&p);
        save_atomic(&p, &sample_snapshot()).unwrap();

        let mut ops = MockOps::default();
        run_restore_transaction(&mut ops, &p).unwrap();
        assert_eq!(
            ops.log,
            vec![
                "apply_snapshot",
                "disable_virtual",
                "close_curtain",
                "clear_isolated",
            ]
        );
        assert!(ops.phys_active);
        assert!(!ops.virt_enabled);
        assert!(!exists(&p));

        // 幂等二次调用不会失败也不会重复 disable_virtual
        ops.log.clear();
        run_restore_transaction(&mut ops, &p).unwrap();
        assert_eq!(ops.log, vec!["apply_db", "close_curtain", "clear_isolated"]);
    }

    #[test]
    fn restore_falls_back_to_extend_then_clone_when_snapshot_and_db_fail() {
        let p = temp_path("fallback");
        let _ = remove(&p);
        save_atomic(&p, &sample_snapshot()).unwrap();

        let mut ops = MockOps {
            snap_ok: false,
            db_ok: false,
            extend_ok: false,
            clone_ok: true,
            ..MockOps::default()
        };
        run_restore_transaction(&mut ops, &p).unwrap();
        assert_eq!(
            ops.log,
            vec![
                "apply_snapshot",
                "apply_db",
                "apply_extend",
                "apply_clone",
                "disable_virtual",
                "close_curtain",
                "clear_isolated",
            ]
        );
        assert!(ops.phys_active);
        assert!(!ops.virt_enabled);
        assert!(!exists(&p));
    }

    #[test]
    fn restore_re_applies_if_disabling_virtual_drops_physical_display() {
        let p = temp_path("reverify");
        let _ = remove(&p);
        save_atomic(&p, &sample_snapshot()).unwrap();

        let mut ops = MockOps {
            drop_phys_on_disable: true,
            ..MockOps::default()
        };
        run_restore_transaction(&mut ops, &p).unwrap();
        assert_eq!(
            ops.log,
            vec![
                "apply_snapshot",
                "disable_virtual",
                "apply_snapshot",
                "close_curtain",
                "clear_isolated",
            ]
        );
        assert!(ops.phys_active);
        assert!(!ops.virt_enabled);
    }
}
