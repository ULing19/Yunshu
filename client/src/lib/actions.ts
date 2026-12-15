// 跨组件的操作：连接、我的设备、重新打开关闭的会话、关闭控制台 / 切换为被控端（先确认）、全屏。
import { api, toProblem, type AccountState, type HostShareInfo, type PowerAction, type QualitySettings, type SavedDevice, type SessionEvent, type SyncActionResult, type WebDavConfig } from "./api";
import * as devices from "./devices";
import { setLang, t } from "./i18n";
import { OS } from "./platform";
import { presetSettings } from "./presets";
import { formatDeviceInvite } from "./qrInvite";
import { RemoteSession } from "./session";
import { sshStore } from "./sshClient";
import { applyFrontendPrefs, emptyDraft, exportFrontendPrefs, store } from "./store";

export { fmtCode } from "./devices";

/** Apply an account transition and invalidate any work scoped to the previous identity. */
export function updateAccountState(
  next: AccountState | null,
  options: { endSessions?: boolean; hydrate?: boolean } = {},
): boolean {
  const previous = store.get().account;
  const previousUserId = previous?.loggedIn ? previous.userId : null;
  const nextUserId = next?.loggedIn ? next.userId : null;
  const identityChanged = previousUserId !== nextUserId;

  if (identityChanged) resetAccountScopedData();
  store.setAccount(next);
  if (identityChanged) sshStore.setAccountScope(nextUserId);

  const endSessions = options.endSessions ?? (identityChanged || !!(next?.enabled && !next.loggedIn));
  if (endSessions) {
    cancelConnection();
    for (const session of [...store.get().sessions]) store.remove(session.id);
  }

  if (identityChanged && next?.loggedIn && options.hydrate !== false) hydrateAuthorized();
  return identityChanged;
}

/** Load account-authorized application state after login or an account switch. */
export function hydrateAuthorized() {
  void api.appInfo().then((info) => {
    store.setApp(info);
    setLang(info.lang);
  });
  void api.serverStatus().then(store.setServer);
  void api.tray?.state().then(store.setTray);
  void loadDevices().then(() => runWebDavAutoSync(true));
}

/** 新建连接标签里正在连的会话（关掉这个标签就放弃） */
let pending: RemoteSession | null = null;

export interface AccountDataScope {
  revision: number;
  userId: string | null;
}

let accountDataRevision = 0;

function activeAccountUserId(): string | null {
  const account = store.get().account;
  return account?.loggedIn && account.userId ? account.userId : null;
}

export function captureAccountDataScope(): AccountDataScope {
  return { revision: accountDataRevision, userId: activeAccountUserId() };
}

function isCurrentAccountDataScope(scope: AccountDataScope): boolean {
  return scope.revision === accountDataRevision && scope.userId === activeAccountUserId();
}

/**
 * 怎么连：配对码（对方要求配对时；对方的身份变了、用户确认是重装之后也是重新配对，
 * 配对码认的就是对方，记着的旧公钥不作数，见 airhand_proto::handshake 的"身份"）
 */
export interface OpenOptions {
  pairing?: string | null;
  hostKey?: string | null;
  viewOnly?: boolean;
}

/** Address entries, recent tabs and typed codes use the same connection lifecycle. */
export async function openSession(code: string, settings: QualitySettings, opts: OpenOptions = {}): Promise<void> {
  const target = code.trim();
  const st = store.get();
  if (!target || st.draft?.busy) return;
  const direct = target.includes(":");
  // A key from discovery is a lookup hint. Only a saved, verified key may pin a peer.
  const saved = st.devices.find((d) => d.code === target)
    ?? st.devices.find((d) => devices.isSameDevice(d, { code: target, hostKey: opts.hostKey }));
  const dup = st.sessions.find((s) => devices.isSameDevice(s, { code: target, hostKey: saved?.hostKey }));
  if (dup) {
    if (opts.viewOnly !== undefined) dup.setViewOnly(opts.viewOnly);
    if (st.view === "new") store.closeDraft();
    store.setView(dup.id);
    if (dup.state === "closed") {
      if (opts.pairing) dup.pairWith(opts.pairing);
      else dup.reconnect();
    }
    return;
  }
  store.setNavPage("remote");
  store.patchDraft({
    mode: direct ? "direct" : "relay",
    ...(direct ? { directAddr: target } : { digits: target.split("") }),
    pairing: opts.pairing ?? "",
    viewOnly: !!opts.viewOnly,
    busy: true,
    error: null,
  });
  let session: RemoteSession | null = null;
  try {
    session = new RemoteSession(target, settings, saved, opts.pairing, direct ? target : undefined, !!opts.viewOnly);
    pending = session;
    await session.open();
    if (pending !== session) return;
    store.add(session);
    if (session.sid !== null) rememberSession(session);
    session.onConnected = rememberSession;
    session.onSettingsChange = rememberQuality;
    session.onInputSettingsChange = rememberInputSettings;
  } catch (error) {
    session?.dispose();
    if (pending === session) store.patchDraft({ busy: false, error: toProblem(error) });
  } finally {
    if (pending === session) pending = null;
  }
}

export function cancelConnection() {
  const session = pending;
  pending = null;
  session?.dispose();
  store.patchDraft({ busy: false, error: null, pairing: "" });
}

/** 关闭新建连接标签（正在连接就放弃） */
export function closeDraft() {
  const st = store.get();
  if (!st.draft || st.sessions.length === 0) return;
  cancelConnection();
  store.closeDraft();
}

/** 关闭标签：会话标签 = 断开连接，新建连接标签 = 放弃输入 */
export function closeTab(view: string) {
  if (view === "new") closeDraft();
  else if (view !== "grid") store.remove(view);
}

/** 重新打开最近关闭的会话（Ctrl+Shift+T） */
export function reopenLast() {
  const r = store.get().recent[0];
  if (!r) return;
  store.newTab();
  void openSession(r.code, r.settings);
}

/**
 * 从设备列表直接向远端 Windows 设备下发电源命令（锁屏 / 睡眠 / 重启 / 关机）：
 * - 若当前已有活跃远控会话，直接复用发送；
 * - 否则建立一条轻量 transferOnly 加密控制会话（不请求视频/音频、不唤醒屏幕），下发后短暂等待并断开。
 */
export async function sendDevicePower(d: SavedDevice, action: PowerAction): Promise<void> {
  const dup = store
    .get()
    .sessions.find((s) => s.state === "live" && devices.isSameDevice(s, d));
  if (dup) {
    await dup.sendPower(action);
    return;
  }
  const canvas = document.createElement("canvas");
  canvas.width = 2;
  canvas.height = 2;
  const view = api.view(canvas, {
    size: () => {},
    cursor: () => {},
    undecodable: () => {},
    recovered: () => {},
    stats: () => {},
  });
  let sid: number | null = null;
  let supported: boolean | null = null;
  const onEvent = (event: SessionEvent) => {
    if (event.type === "hello") {
      supported = (event.platform === "windows" || event.platform === "mac") &&
        (event.supportsPower ?? event.platform === "windows");
    }
  };
  try {
    const opts = {
      resume: d.resume,
      hostKey: d.hostKey,
      pairing: null,
      settings: presetSettings("balanced", "h264"),
      audio: false,
      transferOnly: true,
    };
    const isDirect = d.code.includes(":");
    const info = isDirect
      ? await api.connectDirect(d.code, opts, view, onEvent, false)
      : await api.connect(d.code, opts, view, onEvent, false);
    sid = info.sid;
    for (let wait = 0; supported === null && wait < 100; wait++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!supported) throw new Error(t("power.unavailable"));
    await api.command({ cmd: "power", sid, action });
    await new Promise((r) => setTimeout(r, 380));
  } finally {
    if (sid !== null) {
      await api.command({ cmd: "disconnect", sid }).catch(() => {});
    }
    view.dispose();
  }
}

// ── 我的设备 ──

/** 读出保存的设备（打开控制台时） */
export async function loadDevices() {
  const scope = captureAccountDataScope();
  sshStore.setOnHostsChanged(() => scheduleWebDavAutoSync(1200));
  const list = await api.loadDevices(scope.userId ?? undefined).catch((e) => {
    console.warn("can't load the saved devices", e);
    return null;
  });
  if (!isCurrentAccountDataScope(scope)) return;
  void sshStore.syncFromBackend();
  // 读的时候控制台里可能已经记下了新连上的（很少见）：按 code / hostKey 自动去重合并
  const now = store.get().devices;
  const merged = list ? devices.dedupDevices([...now, ...list]) : devices.dedupDevices(now);
  store.setDevices(merged.slice(0, devices.MAX_DEVICES), list !== null);
  if (list && (now.length > 0 || merged.length !== list.length)) saveDevices();
}

/** 保存：一次只存一份，存的时候取最新的列表（连续几次变化只存最后一次，也不会旧的盖掉新的） */
let saving: Promise<void> = Promise.resolve();
let dirty = false;
/** 还没存完的次数 */
let unsaved = 0;

function saveDevices() {
  if (!store.get().devicesSaved) return;
  const scope = captureAccountDataScope();
  dirty = true;
  unsaved++;
  saving = saving.then(async () => {
    try {
      if (!isCurrentAccountDataScope(scope)) return;
      if (!dirty) return;
      dirty = false;
      await api.saveDevices(store.get().devices, scope.userId ?? undefined).catch((e) => console.warn("can't save the devices", e));
      if (isCurrentAccountDataScope(scope)) scheduleWebDavAutoSync();
    } finally {
      unsaved--;
    }
  });
}

// ── WebDAV 自动同步与结果应用 ──

let suppressAutoSync = false;
let autoSyncTimer: number | undefined;
let periodicSyncTimer: number | undefined;
let autoSyncInFlight = false;
let queuedRemotePullScope: AccountDataScope | null = null;
let queuedAutoSyncScope: AccountDataScope | null = null;

export function resetAccountScopedData() {
  accountDataRevision++;
  dirty = false;
  clearTimeout(autoSyncTimer);
  autoSyncTimer = undefined;
  clearInterval(periodicSyncTimer);
  periodicSyncTimer = undefined;
  queuedRemotePullScope = null;
  queuedAutoSyncScope = null;
  store.setDevices([], false);
}

function drainQueuedRemotePull() {
  if (autoSyncInFlight) return;
  const pullScope = queuedRemotePullScope;
  if (pullScope) {
    queuedRemotePullScope = null;
    if (isCurrentAccountDataScope(pullScope)) {
      void runWebDavRemotePull(pullScope.userId ?? undefined, pullScope);
      return;
    }
  }
  const autoSyncScope = queuedAutoSyncScope;
  queuedAutoSyncScope = null;
  if (autoSyncScope && isCurrentAccountDataScope(autoSyncScope)) {
    void runWebDavAutoSync();
  }
}

/** 把 WebDAV 恢复/同步返回的设备、服务器与前端偏好立即反映到界面与状态里 */
export async function applyWebDavSyncResult(
  res: SyncActionResult,
  scope: AccountDataScope = captureAccountDataScope(),
): Promise<void> {
  if (!isCurrentAccountDataScope(scope)) return;
  suppressAutoSync = true;
  try {
    if (res.appliedDevices) {
      if (!isCurrentAccountDataScope(scope)) return;
      store.setDevices(devices.dedupDevices(res.appliedDevices), store.get().devicesSaved);
      void sshStore.syncFromBackend();
    }
    if (res.appliedShared || res.appliedDesktop) {
      if (!isCurrentAccountDataScope(scope)) return;
      applyFrontendPrefs(res.appliedShared, res.appliedDesktop);
    }
    if (res.appliedServer || res.appliedDesktop) {
      const info = await api.appInfo().catch(() => null);
      if (info && isCurrentAccountDataScope(scope)) {
        store.setApp(info);
        setLang(info.lang);
      }
    }
  } finally {
    suppressAutoSync = false;
  }
}

/** 按当前配置刷新周期定时同步定时器（分钟数 <= 0 或关闭自动同步时停用） */
export async function refreshWebDavPeriodicSync(cfg?: WebDavConfig): Promise<void> {
  clearInterval(periodicSyncTimer);
  periodicSyncTimer = undefined;
  const dav = api.webdav;
  if (!dav) return;
  const scope = captureAccountDataScope();
  try {
    const st = store.get();
    const accountMode = !!(st.app?.authRequired || st.account?.enabled);
    if (accountMode && !st.account?.loggedIn) return;
    const c = cfg ?? (await dav.loadConfig());
    if (!isCurrentAccountDataScope(scope)) return;
    if (!c.autoSync || (!accountMode && !c.url.trim()) || c.autoSyncIntervalMin <= 0) return;
    const ms = Math.max(60_000, c.autoSyncIntervalMin * 60_000);
    periodicSyncTimer = window.setInterval(() => {
      void runWebDavAutoSync();
    }, ms);
  } catch {
    // 读配置失败时不启动定时器
  }
}

/** 延迟触发一次云同步 */
export function scheduleWebDavAutoSync(delayMs = 2500) {
  if (!api.webdav || suppressAutoSync) return;
  clearTimeout(autoSyncTimer);
  autoSyncTimer = window.setTimeout(() => {
    autoSyncTimer = undefined;
    void runWebDavAutoSync();
  }, delayMs);
}

/** 启动时或定时/变更防抖后执行一次静默云同步 */
export async function runWebDavAutoSync(initPeriodic = false): Promise<void> {
  const dav = api.webdav;
  if (!dav || suppressAutoSync) return;
  const scope = captureAccountDataScope();
  if (autoSyncInFlight) {
    queuedAutoSyncScope = scope;
    return;
  }
  const st = store.get();
  const accountMode = !!(st.app?.authRequired || st.account?.enabled);
  if (accountMode && !st.account?.loggedIn) return;
  autoSyncInFlight = true;
  try {
    const cfg = await dav.loadConfig();
    if (!isCurrentAccountDataScope(scope)) return;
    if (initPeriodic) void refreshWebDavPeriodicSync(cfg);
    if (!cfg.autoSync || (!accountMode && !cfg.url.trim())) return;
    const locked = !!store.get().app?.addressesLocked || accountMode;
    const res = await dav.sync(
      {
        sourceProfile: accountMode ? "__all__" : cfg.sourceProfile || "__all__",
        syncDevices: cfg.syncDevices,
        syncServer: locked ? false : cfg.syncServer,
        syncSettings: cfg.syncSettings,
      },
      exportFrontendPrefs(),
    );
    await applyWebDavSyncResult(res, scope);
  } catch (e) {
    console.warn("Cloud auto-sync failed", e);
  } finally {
    autoSyncInFlight = false;
    drainQueuedRemotePull();
  }
}

/** Apply a realtime account update without uploading the local profile back to the server. */
export async function runWebDavRemotePull(
  expectedUserId?: string,
  expectedScope?: AccountDataScope,
): Promise<boolean> {
  const dav = api.webdav;
  if (!dav || suppressAutoSync) return false;
  const scope = expectedScope ?? captureAccountDataScope();
  if (!isCurrentAccountDataScope(scope)) return false;
  if (expectedUserId && scope.userId !== expectedUserId) return false;
  if (autoSyncInFlight) {
    queuedRemotePullScope = scope;
    return true;
  }
  const state = store.get();
  const accountMode = !!(state.app?.authRequired || state.account?.enabled);
  if (!accountMode || !state.account?.loggedIn) return false;

  autoSyncInFlight = true;
  try {
    const cfg = await dav.loadConfig();
    if (!isCurrentAccountDataScope(scope)) return false;
    if (!cfg.autoSync) return false;
    const result = await dav.pullRemote(exportFrontendPrefs());
    if (!isCurrentAccountDataScope(scope)) return false;
    await applyWebDavSyncResult(result, scope);
    return true;
  } catch (error) {
    console.warn("Cloud realtime pull failed", error);
    return false;
  } finally {
    autoSyncInFlight = false;
    drainQueuedRemotePull();
  }
}

function setDevices(list: SavedDevice[]) {
  if (list === store.get().devices) return;
  store.setDevices(list);
  saveDevices();
}

/** 连上了：记下这台电脑（名字、系统、重连凭证、画质、鼠标模式、时间） */
export function rememberSession(s: RemoteSession) {
  const seen = {
    code: s.code,
    name: s.hostName,
    os: s.hostOs,
    resume: s.resumeToken,
    quality: s.settings,
    hostKey: s.hostKey,
    mouse: s.mouseMode,
    swapCtrlCommand: s.swapCtrlCommand,
  };
  setDevices(devices.remember(store.get().devices, seen, Date.now()));
}

/** 画质改了：下次用同样的画质连（只更新已经记下的） */
function rememberQuality(s: RemoteSession) {
  setDevices(devices.patchDevice(store.get().devices, s.code, { quality: s.settings }, s.hostKey));
}

/** 输入偏好按设备记住（只更新已经记下的） */
function rememberInputSettings(s: RemoteSession) {
  setDevices(devices.patchDevice(store.get().devices, s.code, { mouse: s.mouseMode, swapCtrlCommand: s.swapCtrlCommand }, s.hostKey));
}

export const renameDevice = (code: string, name: string) =>
  setDevices(devices.renameDevice(store.get().devices, code, name));
export const setDeviceGroup = (code: string, group: string | null) =>
  setDevices(devices.setDeviceGroup(store.get().devices, code, group));
export const renameDeviceGroup = (oldGroup: string, newGroup: string) =>
  setDevices(devices.renameDeviceGroup(store.get().devices, oldGroup, newGroup));
export const forgetDevice = (code: string) => setDevices(devices.forgetDevice(store.get().devices, code));
export const restoreDevice = (d: SavedDevice) => setDevices(devices.restoreDevice(store.get().devices, d));

/** 等正在保存的存完（关闭控制台之前） */
const devicesSaved = () => Promise.race([saving, new Promise((r) => setTimeout(r, 1500))]);

/** 弹出本机一码双联配对二维码（自动附带 ScanDrop 房间与密钥，手机端扫一次同时配对远控并连入文件快传） */
export async function openHostQrModal(): Promise<boolean> {
  if (!api.hostShareInfo) return false;
  try {
    const info: HostShareInfo = await api.hostShareInfo();
    if (!info.code) return false;
    const locked = !!store.get().app?.addressesLocked;
    const hasDrop = !!(info.sdRoom && info.sdKey);
    const uri = formatDeviceInvite({
      code: info.code,
      pairing: info.pairingLocked ? null : info.pairing,
      name: info.hostname,
      server: locked ? null : info.server,
      fp: locked ? null : info.serverFp,
      sdRoom: info.sdRoom ?? null,
      sdKey: info.sdKey ?? null,
    });
    store.openQrModal({
      title: t("qr.hostTitle"),
      subtitle: hasDrop
        ? info.pairedCount > 0
          ? t("qr.hostUnifiedPairedSubtitle", { count: info.pairedCount })
          : t("qr.hostUnifiedSubtitle")
        : info.pairedCount > 0
          ? t("qr.hostPairedSubtitle", { count: info.pairedCount })
          : t("qr.hostSubtitle"),
      uri,
    });
    return true;
  } catch {
    return false;
  }
}

/** 键盘回到当前会话的远程画面（关掉主菜单之后等） */
export function focusActive() {
  const st = store.get();
  st.sessions.find((s) => s.id === st.view)?.focus();
}

/** 新建连接标签：清空输入 */
export function resetDraft() {
  store.patchDraft({ digits: emptyDraft().digits, pairing: "", error: null });
}

// ── 关闭控制台 / 切换为被控端 ──

/** 还连着（或者在等、在重连）的会话数：为 0 时关闭控制台不会丢掉什么，不用问 */
const activeSessions = () => store.get().sessions.filter((s) => s.state !== "closed").length;

/**
 * 窗口要关闭了（标题栏的关闭按钮、任务栏、Alt+F4、macOS 的红灯，见 App 里的 onCloseRequested）：
 * 关闭控制台 = 断开所有会话、回到被控端模式，有会话时先问一下。返回 true 表示直接关
 */
export function allowClose(): boolean {
  const n = activeSessions();
  if (n > 0) {
    store.setConfirm({ kind: "close", sessions: n });
    return false;
  }
  // 我的设备还没存完：存完再关
  if (unsaved > 0) {
    void devicesSaved().then(() => api.frame?.destroy());
    return false;
  }
  return true;
}

/** 切换为被控端（关闭控制台）。有会话时先问一下 */
export function requestToHost() {
  const n = activeSessions();
  if (n === 0) return void quit("toHost");
  store.setConfirm({ kind: "toHost", sessions: n });
}

/** 用户确认之后 */
export async function quit(kind: "close" | "toHost") {
  store.setConfirm(null);
  await devicesSaved();
  if (kind === "toHost" || !api.frame) await api.switchToHost();
  else await api.frame.destroy();
}

// ── 全屏 ──

// Keyboard Lock API：全屏时捕获 Win、Alt+Tab 等系统快捷键并发送给远端
type KeyboardLock = { lock?: (codes?: string[]) => Promise<void>; unlock?: () => void };
const keyboardApi = () => (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;

// macOS 桌面版只用窗口全屏：WKWebView 不支持键盘锁定，网页全屏没有用处，
// 而且 WebKit 会把网页挪进它自己的全屏窗口，再加上窗口全屏就成了两个全屏空间
const WEB_FULLSCREEN = !(api.frame && OS === "mac");

/** 进入 / 退出全屏（网页全屏 + 键盘锁定 + 窗口全屏）。可以重复调用 */
export async function applyFullscreen(on: boolean) {
  if (WEB_FULLSCREEN && on) {
    // 先进入网页全屏（Keyboard Lock 的前提），再让窗口全屏
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.().catch(() => {});
    await keyboardApi()?.lock?.().catch(() => {});
  } else if (WEB_FULLSCREEN) {
    keyboardApi()?.unlock?.();
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
  }
  await api.setWindowFullscreen(on).catch(() => {});
}

export async function toggleFullscreen() {
  const next = !store.get().immersive;
  store.setImmersive(next);
  await applyFullscreen(next);
}

