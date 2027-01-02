//! 管理虚拟显示器的线程（Windows）：每一轮看一眼现在的样子，按 [`Plan`] 走一步（见 `super::plan`）。
//!
//! 有会话的时候第一个会话加入时启动，进程退出时（[`super::shutdown`]）恢复原样再结束。改显示设置、启用停用设备
//! 都要几百毫秒到几秒，放在自己的线程上，不挡会话的任务；改完了告诉会话（`Hub::displays`），
//! 会话马上重新列出显示器，不等定时检查。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tracing::{info, warn};

use super::block::Blocker;
use super::plan::{Plan, Step, Wants};
use super::snapshot::{self, RestoreOps, TopologySnapshot};
use super::{HUB, Mode, device, fail, fail_extend_gen, topology};
use crate::host::desktop;

/// 序列化并幂等化所有恢复入口（正常退出、断线超时、panic hook、Drop、服务重启自检）
static RESTORE_LOCK: Mutex<()> = Mutex::new(());

/// Watchdog 超时：若防窥或虚拟屏处于激活状态，且超过该时长无活跃会话，强制执行 `restore()` 事务
const WATCHDOG_NO_SESSION: Duration = Duration::from_secs(95);

/// 有事的时候多久看一次（启用之后等它出来、改完设置之后看结果）
const BUSY: Duration = Duration::from_millis(500);
/// 有会话的时候多久看一次（发现显示器关了电源）
const WATCH: Duration = Duration::from_secs(1);
/// Check display topology more often while an extended virtual display is active.
const EXTEND_WATCH: Duration = Duration::from_millis(250);
/// 没事的时候多久看一次（有会话加入、开关防窥都会马上叫醒它）
const IDLE: Duration = Duration::from_secs(30);
/// 启用之后这么久虚拟显示器还没出来，防窥就算失败
const APPEAR: Duration = Duration::from_secs(15);
/// 查不到显示设置时，先这么多次每 [`BUSY`] 再看一次，之后每 5 秒
const LOOK_TRIES: u32 = 10;
/// 连着这么多轮都要"只留虚拟显示器"（改不成，或者改完了又被放回去），防窥就算失败
const MAX_FAILURES: u32 = 4;

pub(super) fn spawn() {
    if let Err(e) = std::thread::Builder::new()
        .name("airhand-virtual-display".into())
        .spawn(run)
    {
        warn!("can't start the virtual display manager: {e}");
        let mut w = HUB.wants.lock().unwrap();
        w.running = false;
    }
}

fn bump() {
    HUB.displays.send_modify(|g| *g = g.wrapping_add(1));
}

/// 管理线程退出/panic 兜底守卫：异常 unwind 时也必须放开键鼠并执行恢复事务
struct ManagerGuard {
    clean_exit: bool,
}

impl Drop for ManagerGuard {
    fn drop(&mut self) {
        if !self.clean_exit {
            warn!("virtual display manager exited abnormally, running emergency restore");
            emergency_restore();
        }
    }
}

/// 切换显示拓扑前将当前物理拓扑原子落盘（已有快照时绝不覆盖）
fn persist_pre_change_snapshot(curtain_active: bool) {
    let path = snapshot::default_path();
    match topology::capture_snapshot(curtain_active) {
        Ok(snap) => {
            if !snap.displays.is_empty() {
                match snapshot::save_if_absent(&path, &snap) {
                    Ok(true) => info!(
                        displays = snap.displays.len(),
                        primary = ?snap.primary_id,
                        path = %path.display(),
                        "persisted display topology snapshot"
                    ),
                    Ok(false) => {}
                    Err(e) => warn!("can't persist topology snapshot: {e:#}"),
                }
            }
        }
        Err(e) => warn!("can't capture topology snapshot before display switch: {e:#}"),
    }
}

fn run() {
    info!("virtual display manager started");
    let mut guard = ManagerGuard { clean_exit: false };
    let mut plan = Plan::new(device::was_isolated() || snapshot::exists(&snapshot::default_path()));
    let mut blocker: Option<Blocker> = None;
    let mut enabled_at: Option<Instant> = None;
    let mut failures = 0u32;
    let mut extend_failures = 0u32;
    // 连着几次查不到显示设置了
    let mut look_failures = 0u32;
    // 最近看到的本机主显示器的分辨率：无控制端预协商时虚拟显示器用一样的
    let mut physical_mode = Mode::default();
    // 上一次已成功应用到虚拟显示器的模式（控制端旋转/分屏/扩展分辨率变更时触发重设）
    let mut applied_mode: Option<Mode> = None;
    // 针对某个目标分辨率模式已经重启过一次驱动写 vdd_settings.xml：防死循环（防窥与无线副屏共用）
    let mut bounced_mode: Option<Mode> = None;
    // 这次启用之后已经把虚拟显示器换成了目标模式
    let mut mode_set = false;
    let mut restore_retry_at = None;
    // Watchdog：记录无任何活跃会话的起始时刻
    let mut no_session_since: Option<Instant> = None;
    loop {
        let now = Instant::now();
        let (wants, extend_want_gen, stopping, has_live_sessions, preferred_mode) = {
            let w = HUB.wants.lock().unwrap();
            let extend_want_gen = if w.stopping {
                None
            } else {
                w.extend_wanted_with_gen(now)
            };
            let wants = Wants {
                privacy: w.privacy(now),
                extend: extend_want_gen.is_some(),
                sessions: w.sessions(now),
            };
            (
                wants,
                extend_want_gen,
                w.stopping,
                !w.sessions.is_empty(),
                w.preferred_mode,
            )
        };
        if has_live_sessions {
            no_session_since = None;
        } else if no_session_since.is_none() {
            no_session_since = Some(now);
        }
        // Watchdog 兜底：无活跃会话超过 WATCHDOG_NO_SESSION 时，强制清除防窥/虚拟屏诉求并恢复
        let watchdog_fired = no_session_since
            .is_some_and(|since| now.saturating_duration_since(since) >= WATCHDOG_NO_SESSION);
        if watchdog_fired && (plan.isolated || blocker.is_some() || snapshot::exists(&snapshot::default_path())) {
            warn!(
                idle_secs = WATCHDOG_NO_SESSION.as_secs(),
                "display topology watchdog fired with no active session, forcing restore transaction"
            );
            {
                let mut w = HUB.wants.lock().unwrap();
                w.holders.clear();
                w.physical_adaptive.clear();
                w.linger = None;
                w.idle_since = None;
                super::publish(&w);
            }
            super::physical::restore();
            if let Err(e) = restore_transaction(&mut blocker) {
                warn!("watchdog restore transaction failed: {e:#}");
            } else {
                plan.isolated = false;
                enabled_at = None;
                bump();
            }
        }
        // 要退出了：什么都不要了，恢复原样
        let wants = if stopping || watchdog_fired {
            Wants::default()
        } else {
            wants
        };
        let (extend_gen, extend_want) = if stopping || watchdog_fired || wants.privacy {
            (None, None)
        } else {
            match extend_want_gen {
                Some((g, spec)) => (Some(g), Some(spec)),
                None => (None, None),
            }
        };
        if !wants.privacy && extend_want.is_none() {
            extend_failures = 0;
            bounced_mode = None;
        } else if extend_want.is_none() {
            extend_failures = 0;
        }
        if wants.privacy && blocker.is_none() {
            blocker = Some(Blocker::start());
        } else if !wants.privacy {
            blocker = None;
        }
        desktop::follow();
        let facts = device::enabled().and_then(topology::facts);
        let facts = match facts {
            Ok(f) => {
                look_failures = 0;
                f
            }
            Err(e) => {
                look_failures += 1;
                if look_failures == 1 || look_failures.is_multiple_of(LOOK_TRIES) {
                    warn!("can't look at the displays: {e:#}");
                }
                // 设备没了（例如刚在卸载时删掉了）：不再管了，下一个会话加入时重新看能不能用
                if !device::usable() {
                    break;
                }
                // 插拔显示器的那一下常常查不到（实测拔掉 HDMI 时 `ERROR_GEN_FAILURE`），马上就好：很快再看，
                // 不然补屏要晚好几秒。一直查不到就慢下来
                wait(if look_failures < LOOK_TRIES {
                    BUSY
                } else {
                    Duration::from_secs(5)
                });
                continue;
            }
        };
        if facts.physical_active
            && !plan.isolated
            && let Some(m) = topology::primary_mode()
        {
            physical_mode = m;
        }
        let mode = preferred_mode.unwrap_or(physical_mode);
        let target_mode = match extend_want {
            Some(spec) => Mode {
                width: spec.width as u32,
                height: spec.height as u32,
                hz: spec.hz as u32,
            },
            None => mode,
        };
        if applied_mode != Some(target_mode) {
            mode_set = false;
        }
        let step = plan.step(wants, &facts, now);
        let mut busy = true;
        match step {
            Step::Idle => {
                busy = false;
                failures = 0;
                extend_failures = 0;
                if facts.virtual_active && !mode_set {
                    let can_bounce = (extend_want.is_some() || wants.privacy)
                        && bounced_mode != Some(target_mode);
                    match topology::apply_mode(target_mode, !can_bounce) {
                        Ok(true) => {
                            mode_set = true;
                            applied_mode = Some(target_mode);
                            bump();
                        }
                        Ok(false) => {}
                        Err(e) => {
                            if (extend_want.is_some() || wants.privacy)
                                && bounced_mode != Some(target_mode)
                            {
                                // MttVDD 驱动只在启动时读取 vdd_settings.xml：目标分辨率或刷新率不在列表里时重写配置并重启设备一次
                                info!(?target_mode, "reloading virtual display driver for requested mode: {e:#}");
                                bounced_mode = Some(target_mode);
                                if let Err(we) = device::write_settings(target_mode) {
                                    warn!("{we:#}");
                                    if extend_want.is_some() {
                                        fail_extend_gen(extend_gen, crate::host::capture::wire_detail(&we));
                                    } else {
                                        mode_set = true;
                                        applied_mode = Some(target_mode);
                                    }
                                } else {
                                    match device::set_enabled(false) {
                                        Ok(()) => {
                                            enabled_at = None;
                                            busy = true;
                                            bump();
                                        }
                                        Err(de) => {
                                            warn!("{de:#}");
                                            if extend_want.is_some() {
                                                fail_extend_gen(
                                                    extend_gen,
                                                    crate::host::capture::wire_detail(&de),
                                                );
                                            } else {
                                                mode_set = true;
                                                applied_mode = Some(target_mode);
                                            }
                                        }
                                    }
                                }
                            } else if extend_want.is_some() {
                                warn!("{e:#}");
                                fail_extend_gen(extend_gen, crate::host::capture::wire_detail(&e));
                            } else {
                                info!("{e:#}");
                                mode_set = true;
                                applied_mode = Some(target_mode);
                            }
                        }
                    }
                }
            }
            Step::Wait => {
                // 不是这里启用的（进程启动之前就启用着）：从现在算起
                let since = *enabled_at.get_or_insert(now);
                if now.duration_since(since) > APPEAR {
                    // 看得出是没出来，还是出来了没认出来（#50）
                    info!("displays: {}", topology::describe());
                    if wants.privacy {
                        fail("the virtual display didn't show up".into());
                    } else if wants.extend {
                        fail_extend_gen(extend_gen, "the virtual display didn't show up".into());
                    }
                }
            }
            Step::Enable => {
                info!(mode = ?target_mode, "enabling the virtual display");
                // 防窥隔离前先还原物理屏临时自适应分辨率，确保拓扑快照记录原始分辨率
                if wants.privacy {
                    super::physical::restore();
                }
                persist_pre_change_snapshot(wants.privacy);
                if let Err(e) = device::write_settings(target_mode) {
                    warn!("{e:#}");
                }
                match device::set_enabled(true) {
                    Ok(()) => {
                        enabled_at = Some(now);
                        mode_set = false;
                        applied_mode = None;
                        bump();
                    }
                    Err(e) => {
                        warn!("{e:#}");
                        if wants.privacy {
                            fail(crate::host::capture::wire_detail(&e));
                        } else if wants.extend {
                            fail_extend_gen(extend_gen, crate::host::capture::wire_detail(&e));
                        }
                    }
                }
            }
            Step::Disable => {
                info!("disabling the virtual display");
                match device::set_enabled(false) {
                    Ok(()) => {
                        enabled_at = None;
                        mode_set = false;
                        applied_mode = None;
                        bump();
                    }
                    Err(e) => {
                        warn!("{e:#}, trying again in a moment");
                        plan.disable_failed(Instant::now());
                    }
                }
            }
            // 停用刚失败过：等着再试（要退出了也等：不然虚拟显示器就留在桌面上了）
            Step::Backoff => {}
            Step::Extend => {
                info!("attaching the virtual display as an extended monitor");
                extend_failures += 1;
                let r = topology::extend();
                if r.is_ok() {
                    mode_set = false;
                    applied_mode = None;
                    bump();
                }
                if let Err(e) = &r {
                    warn!("{e:#}");
                }
                let give_up = match &r {
                    Err(_) => extend_failures >= MAX_FAILURES,
                    Ok(()) => extend_failures > MAX_FAILURES,
                };
                if give_up {
                    info!("displays: {}", topology::describe());
                    fail_extend_gen(
                        extend_gen,
                        match r {
                            Err(e) => crate::host::capture::wire_detail(&e),
                            Ok(()) => "Windows keeps detaching the virtual display".into(),
                        },
                    );
                }
            }
            Step::Isolate => {
                info!("privacy mode: only the virtual display stays on the desktop");
                super::physical::restore();
                persist_pre_change_snapshot(wants.privacy);
                // 先记下来：改到一半进程没了，下次启动按它恢复
                if !plan.isolated {
                    if let Err(e) = device::set_isolated(true) {
                        warn!("{e:#}");
                        fail(crate::host::capture::wire_detail(&e));
                        continue;
                    }
                    plan.isolated = true;
                }
                // 连着好几次都没改成（报错，或者改完了 Windows 又把本机的显示器放回了桌面）：算失败
                failures += 1;
                let r = topology::isolate();
                if r.is_ok() {
                    mode_set = false;
                    applied_mode = None;
                    bump();
                }
                if let Err(e) = &r {
                    warn!("{e:#}");
                }
                // 改成了的这一次先不算：下一轮看它留没留住
                let give_up = match &r {
                    Err(_) => failures >= MAX_FAILURES,
                    Ok(()) => failures > MAX_FAILURES,
                };
                if give_up {
                    info!("displays: {}", topology::describe());
                    fail(match r {
                        Err(e) => crate::host::capture::wire_detail(&e),
                        Ok(()) => "Windows keeps putting the local displays back".into(),
                    });
                }
            }
            Step::Prune => {
                // 不记进注册表（不是防窥）：进程意外退出之后停用虚拟显示器就够了，Windows 记着的设置没动过
                info!(
                    "the local display was unplugged but is still on the desktop, leaving only the virtual display"
                );
                match topology::isolate() {
                    Ok(()) => {
                        mode_set = false;
                        applied_mode = None;
                        bump();
                    }
                    Err(e) => warn!("{e:#}"),
                }
            }
            Step::Restore => {
                if restore_retry_at.is_none_or(|at| now >= at) {
                    info!("restoring the local displays via unified restore transaction");
                    match restore_transaction(&mut blocker) {
                        Ok(()) => {
                            plan.isolated = false;
                            enabled_at = None;
                            applied_mode = None;
                            restore_retry_at = None;
                            // 若退出防窥后仍有会话勾选了自适应分辨率，按物理屏原生模式接续生效
                            let pref = HUB.wants.lock().unwrap().active_physical_adaptive();
                            if pref.is_some() {
                                super::physical::sync(pref);
                            }
                            bump();
                        }
                        Err(e) => {
                            warn!("{e:#}, trying again in a moment");
                            restore_retry_at = Some(Instant::now() + super::plan::RETRY);
                        }
                    }
                }
            }
        }
        // 只留着虚拟显示器、本机的显示器都撤下了，才算开着防窥；扩展虚拟显示器在桌面上且分辨率已应用，才算就绪
        let extend_ready_name = if extend_want.is_some()
            && step == Step::Idle
            && facts.virtual_active
            && mode_set
        {
            topology::virtual_name()
        } else {
            None
        };
        {
            let mut w = HUB.wants.lock().unwrap();
            let on = plan.isolated && step == Step::Idle && w.privacy(now);
            if w.on != on {
                w.on = on;
                if on {
                    info!("privacy mode is on");
                }
            }
            let next_extend = match (extend_want, extend_ready_name) {
                (Some(spec), Some(name)) if w.extend_wanted(now) == Some(spec) => {
                    Some((spec, name))
                }
                _ => None,
            };
            if w.extend_active != next_extend {
                if let Some((spec, name)) = &next_extend {
                    info!(
                        display = %name,
                        w = spec.width,
                        h = spec.height,
                        hz = spec.hz,
                        "extended virtual display is on"
                    );
                }
                w.extend_active = next_extend;
            }
            super::publish(&w);
            if stopping && step == Step::Idle {
                break;
            }
        }
        let period = if busy {
            BUSY
        } else if wants.extend {
            EXTEND_WATCH
        } else if wants.privacy || wants.sessions || facts.enabled || plan.isolated {
            WATCH
        } else {
            IDLE
        };
        wait(period);
    }
    drop(blocker);
    guard.clean_exit = true;
    let mut w = HUB.wants.lock().unwrap();
    w.running = false;
    w.on = false;
    w.extend_active = None;
    w.usable = device::usable();
    super::publish(&w);
    HUB.wake.notify_all();
    info!("virtual display manager stopped");
}

/// 等 `period`，有人叫醒（会话加入、离开，开关防窥，要退出了）就提前回来
fn wait(period: Duration) {
    let mut w = HUB.wants.lock().unwrap();
    if w.stopping {
        // 要退出了：只差恢复原样那几步，不等太久（出了错也不空转）
        drop(w);
        std::thread::sleep(Duration::from_millis(200));
        return;
    }
    if !w.poked {
        w = HUB
            .wake
            .wait_timeout_while(w, period, |w| !w.poked && !w.stopping)
            .unwrap()
            .0;
    }
    w.poked = false;
}

struct WindowsRestoreOps<'a> {
    blocker: Option<&'a mut Option<Blocker>>,
}

impl RestoreOps for WindowsRestoreOps<'_> {
    fn has_connected_physical(&self) -> anyhow::Result<bool> {
        let enabled = device::enabled().unwrap_or(false);
        Ok(!topology::facts(enabled)?.physical_connected.is_empty())
    }

    fn is_physical_active(&self) -> anyhow::Result<bool> {
        let enabled = device::enabled().unwrap_or(false);
        Ok(topology::facts(enabled)?.physical_active)
    }

    fn apply_snapshot(&mut self, snap: &TopologySnapshot) -> anyhow::Result<()> {
        topology::apply_snapshot(snap)
    }

    fn apply_system_database(&mut self) -> anyhow::Result<()> {
        topology::apply_system_database()
    }

    fn apply_extend_fallback(&mut self) -> anyhow::Result<()> {
        topology::apply_extend_fallback()
    }

    fn apply_clone_fallback(&mut self) -> anyhow::Result<()> {
        topology::apply_clone_fallback()
    }

    fn is_virtual_enabled(&self) -> anyhow::Result<bool> {
        device::enabled()
    }

    fn disable_virtual(&mut self) -> anyhow::Result<()> {
        info!("disabling the virtual display");
        device::set_enabled(false)
    }

    fn close_curtain(&mut self) {
        if let Some(b) = &mut self.blocker {
            **b = None;
        }
    }

    fn clear_isolated_flag(&mut self) -> anyhow::Result<()> {
        device::set_isolated(false)
    }
}

/// 统一、幂等、固定顺序的显示拓扑恢复事务（进程内加锁防重入）。
fn restore_transaction(blocker: &mut Option<Blocker>) -> anyhow::Result<()> {
    let _guard = RESTORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    desktop::follow();
    let mut ops = WindowsRestoreOps {
        blocker: Some(blocker),
    };
    snapshot::run_restore_transaction(&mut ops, &snapshot::default_path())
}

/// panic hook / Drop 兜底同步恢复：不依赖异步运行时与 manager 线程，直接按固定顺序恢复物理主屏并移除虚拟屏。
pub(super) fn emergency_restore() {
    super::physical::restore();
    if !device::usable() {
        return;
    }
    let path = snapshot::default_path();
    let need = snapshot::exists(&path)
        || device::was_isolated()
        || device::enabled().unwrap_or(false);
    if !need {
        return;
    }
    let _guard = RESTORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    desktop::follow();
    let mut ops = WindowsRestoreOps { blocker: None };
    if let Err(e) = snapshot::run_restore_transaction(&mut ops, &path) {
        warn!("emergency display topology restore failed: {e:#}");
    } else {
        info!("emergency display topology restore succeeded");
    }
}

/// 进程启动时、卸载时按相同顺序恢复。发现残留快照、隔离标记或遗留虚拟屏时执行统一恢复事务。
pub(super) fn recover() -> anyhow::Result<()> {
    let path = snapshot::default_path();
    let enabled = device::enabled()?;
    let isolated = device::was_isolated();
    let has_snapshot = snapshot::exists(&path);
    if !enabled && !isolated && !has_snapshot {
        return Ok(());
    }
    info!(
        enabled,
        isolated,
        has_snapshot,
        "detected residual virtual display / topology snapshot on startup, running restore transaction"
    );
    let _guard = RESTORE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    desktop::follow();
    let mut ops = WindowsRestoreOps { blocker: None };
    snapshot::run_restore_transaction(&mut ops, &path)
}
