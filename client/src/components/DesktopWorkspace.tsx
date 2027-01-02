import { useEffect, useMemo, useState, type ReactNode } from "react";
import { closeTab, openSession, setOfficePrivacy, toggleHostPreference } from "../lib/actions";
import { api, type SavedDevice } from "../lib/api";
import { bestCodec } from "../lib/codec";
import { clearDevicePreviews, useDevicePreview } from "../lib/devicePreview";
import { deviceTitle, relativeTime } from "../lib/devices";
import { getLang, useT } from "../lib/i18n";
import { IOS } from "../lib/ios";
import { triggerIosHaptic } from "../lib/download";
import { scanAndApplyIosQr } from "../lib/inviteDispatch";
import { PhoneSessionList } from "./PhoneSessionControls";
import { presetSettings } from "../lib/presets";
import { formatDeviceInvite } from "../lib/qrInvite";
import {
  detectActiveScenario,
  searchSettings,
  SETTINGS_SCENARIOS,
  type SettingsScenarioSpec,
  type SettingsSearchEntry,
} from "../lib/settingsSearch";
import { serverStatus, store, useRemoteDevices, useStore, type NavPage, type SettingsSection } from "../lib/store";
import {
  DropSettingsTab,
  GeneralSettingsTab,
  HostSettingsTab,
  ServerSettingsTab,
  SyncSettingsTab,
  UpdateSettingsTab,
} from "./AppMenu";
import { ConnectView, loadPinnedKeys, MyDevices, togglePinnedKey } from "./ConnectView";
import { DeviceArtwork, inferDeviceKind } from "./DeviceArtwork";
import { IosScreenShare } from "./IosScreenShare";
import { EmbeddedDropPanel } from "./ScanDropWindow";
import { RemoteTunnelModal } from "./RemoteTunnelModal";
import { RemoteTerminalModal } from "./RemoteTerminalModal";
import { targetFromDevice, type RemoteTarget } from "../lib/remoteTools";
import { useSshStore } from "../lib/sshClient";
import {
  IconArrowRight,
  IconAssist,
  IconBolt,
  IconChevron,
  IconClose,
  IconCloud,
  IconDevices,
  IconDrop,
  IconDualPane,
  IconEye,
  IconFolder,
  IconGrid,
  IconMonitor,
  IconMore,
  IconPlug,
  IconPopOut,
  IconQr,
  IconScreenShare,
  IconSearch,
  IconServer,
  IconSettings,
  IconSliders,
  IconStar,
  IconTerminal,
  IconTransfer,
  IconUserCircle,
} from "./Icons";
import { SidebarDeviceIcon, SidebarNavBadgeIcon, type SidebarDeviceOs } from "./FileIcons";
import { Logo } from "./Logo";

type SidebarMode = "expanded" | "compact" | "hidden";
const SIDEBAR_STORAGE_KEY = "yunshu.sidebarMode";

function loadSidebarMode(): SidebarMode {
  if (IOS) return "expanded";
  try {
    const v = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (v === "compact" || v === "hidden" || v === "expanded") return v;
  } catch {
    // ignore storage errors
  }
  return "expanded";
}

function SidebarToggleIcon({ mode }: { mode: "compact" | "expand" | "hide" | "show" }) {
  if (mode === "hide") {
    return (
      <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <path d="M9 3v18" />
        <path d="m15 9-3 3 3 3" />
      </svg>
    );
  }
  if (mode === "show") {
    return (
      <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <path d="M9 3v18" />
        <path d="m13 9 3 3-3 3" />
      </svg>
    );
  }
  if (mode === "compact") {
    return (
      <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="m15 18-6-6 6-6" />
      </svg>
    );
  }
  return (
    <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

interface NavItem {
  id: NavPage;
  label: string;
  icon: ReactNode;
  badge?: string | number | null;
  dot?: boolean;
  show: boolean;
}

export function DesktopWorkspace() {
  const t = useT();
  const navPage = useStore((s) => s.navPage);
  const app = useStore((s) => s.app);
  const account = useStore((s) => s.account);
  const tray = useStore((s) => s.tray);
  const devices = useRemoteDevices();
  const update = useStore((s) => s.update);
  const status = useStore(serverStatus);
  const dropOfferBadge = useStore((s) => s.dropOfferBadge);
  const iosShareActive = useStore((s) => s.iosShareActive);
  const sshHostsCount = useSshStore((s) => s.hosts.length);
  const sshUnread = useSshStore((s) => s.tabs.some((tab) => tab.unread));
  const web = api.kind === "web";
  const waitingCount = useStore(s => s.accountHosts.filter(host => !host.code).length);
  const totalDevicesCount = devices.length + waitingCount + (web ? 0 : sshHostsCount);

  const hasDrop = !web && !!api.scandrop;
  const hasUpdateBadge = !!(update?.enabled && update.state === "available");

  const [sidebarMode, setSidebarModeState] = useState<SidebarMode>(loadSidebarMode);
  const [myDevicesOpen, setMyDevicesOpen] = useState(true);
  const [remoteAssistOpen, setRemoteAssistOpen] = useState(true);
  const [onlyPinned, setOnlyPinned] = useState(false);
  const [selectedDeviceCode, setSelectedDeviceCode] = useState<string | null>(null);
  const [pinnedKeys, setPinnedKeys] = useState<string[]>(loadPinnedKeys);

  useEffect(() => {
    const sync = () => setPinnedKeys(loadPinnedKeys());
    window.addEventListener("yunshu:pinned-changed", sync);
    return () => window.removeEventListener("yunshu:pinned-changed", sync);
  }, []);

  const setSidebarMode = (next: SidebarMode) => {
    setSidebarModeState(next);
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };
  const showSidebarRestore = !IOS && sidebarMode === "hidden";
  const sidebarRestoreBtn = showSidebarRestore ? (
    <button
      type="button"
      className="ws-sidebar-restore-btn"
      title={t("nav.sidebarShow")}
      aria-label={t("nav.sidebarShow")}
      onClick={() => setSidebarMode("expanded")}
    >
      <SidebarToggleIcon mode="show" />
    </button>
  ) : null;

  const pinnedSet = useMemo(() => new Set(pinnedKeys), [pinnedKeys]);
  const sidebarDevices = useMemo(() => {
    const sorted = [...devices].sort((a, b) => {
      const aPin = pinnedSet.has(`dev:${a.code}`) ? 0 : 1;
      const bPin = pinnedSet.has(`dev:${b.code}`) ? 0 : 1;
      if (aPin !== bPin) return aPin - bPin;
      const aLast = a.lastUsed || 0;
      const bLast = b.lastUsed || 0;
      return bLast - aLast;
    });
    return sorted.slice(0, 6);
  }, [devices, pinnedSet]);
  const favoriteCount = useMemo(
    () => devices.filter((d) => pinnedSet.has(`dev:${d.code}`)).length,
    [devices, pinnedSet],
  );
  const selectedDevice = useMemo(
    () => (selectedDeviceCode ? devices.find((d) => d.code === selectedDeviceCode) ?? null : null),
    [devices, selectedDeviceCode],
  );
  const controlledCount = tray?.controllerCount ?? 0;
  const hostReady = !web && !!tray && (tray.showsHost || tray.serviceMode);

  const rawItems: NavItem[] = [
    {
      id: "devices",
      label: t("nav.devices"),
      icon: <IconGrid size={17} />,
      badge: totalDevicesCount > 0 ? totalDevicesCount : null,
      dot: !web && sshUnread,
      show: true,
    },
    {
      id: "remote",
      label: t("nav.remote"),
      icon: <IconBolt size={17} />,
      badge: tray && tray.controllerCount > 0 ? tray.controllerCount : null,
      show: true,
    },
    {
      id: "drop",
      label: t("nav.drop"),
      icon: <IconTransfer size={17} />,
      dot: dropOfferBadge,
      show: hasDrop,
    },
    {
      id: "share",
      label: t("nav.share"),
      icon: <IconScreenShare size={17} />,
      dot: iosShareActive,
      show: IOS,
    },
    {
      id: "settings",
      label: t("settings.title"),
      icon: <IconSettings size={17} />,
      dot: hasUpdateBadge,
      show: true,
    },
  ];
  const navItems = rawItems.filter((x) => x.show);
  const activePage: NavPage = navItems.some((x) => x.id === navPage) ? navPage : "devices";
  const maskedPhone = account?.phone
    ? account.phone.replace(/^(\+86)(\d{3})\d{4}(\d{4})$/, "$1 $2****$3")
    : "";

  return (
    <div className={`ws-shell ${!IOS ? `sidebar-${sidebarMode}` : ""}`}>
      <aside className="ws-sidebar" aria-label={t("nav.sectionMain")}>
        <div
          className="ws-brand"
          data-tauri-drag-region
          onMouseDown={(e) => {
            if (e.button !== 0 || !api.frame) return;
            if ((e.target as HTMLElement).closest("button")) return;
            if (e.detail === 2) void api.frame.toggleMaximize();
            else void api.frame.startDragging?.();
          }}
        >
          <Logo size={24} />
          <div className="ws-brand-meta" data-tauri-drag-region title={`v${app?.version ?? "—"}`}>
            <div className="ws-brand-name" data-tauri-drag-region>
              <span>云枢</span>
            </div>
          </div>
          {!IOS && (
            <div className="ws-sidebar-tools">
              <button
                type="button"
                className="ws-sb-tool-btn"
                title={sidebarMode === "compact" ? t("nav.sidebarExpand") : t("nav.sidebarCompact")}
                aria-label={sidebarMode === "compact" ? t("nav.sidebarExpand") : t("nav.sidebarCompact")}
                onClick={() => setSidebarMode(sidebarMode === "compact" ? "expanded" : "compact")}
              >
                <SidebarToggleIcon mode={sidebarMode === "compact" ? "expand" : "compact"} />
              </button>
              {sidebarMode === "expanded" && (
                <button
                  type="button"
                  className="ws-sb-tool-btn"
                  title={t("nav.sidebarHide")}
                  aria-label={t("nav.sidebarHide")}
                  onClick={() => setSidebarMode("hidden")}
                >
                  <SidebarToggleIcon mode="hide" />
                </button>
              )}
            </div>
          )}
        </div>

        {!IOS && hostReady && (
          <button
            type="button"
            className={`uu-host-card ${controlledCount > 0 ? "controlled" : "idle"}`}
            onClick={() => {
              setSelectedDeviceCode(null);
              store.setNavPage("remote");
            }}
            title={controlledCount > 0 ? t("uu.hostControlledSub", { count: controlledCount }) : t("uu.hostReady")}
          >
            <div className="uu-host-card-row">
              <span className="uu-host-card-title">
                <span className={`dot ${controlledCount > 0 || tray?.hostServer.state === "connected" ? "live" : tray?.hostServer.state === "connecting" ? "connecting" : "closed"}`} />
                <span>{controlledCount > 0 ? t("uu.hostControlledTitle") : t("uu.hostReady")}</span>
              </span>
              <IconPopOut size={13} />
            </div>
            {controlledCount > 0 && (
              <div className="uu-host-card-sub">{t("uu.hostControlledSub", { count: controlledCount })}</div>
            )}
          </button>
        )}

        {!IOS && (
          <div className="uu-tree-scroll" aria-label={t("nav.sectionMain")}>
            <div className="uu-tree-group">
              <button
                type="button"
                className="uu-tree-header"
                aria-expanded={myDevicesOpen}
                onClick={() => setMyDevicesOpen((v) => !v)}
              >
                <span className="uu-tree-header-label">
                  <IconDevices size={15} />
                  <span>{t("nav.devices")}</span>
                </span>
                <span className={`uu-tree-chev ${myDevicesOpen ? "" : "collapsed"}`}>
                  <IconChevron size={13} />
                </span>
              </button>
              {myDevicesOpen && (
                <div className="uu-tree-list">
                  {sidebarDevices.map((d) => {
                    const isSel = activePage === "devices" && selectedDeviceCode === d.code;
                    const isPin = pinnedSet.has(`dev:${d.code}`);
                    return (
                      <SidebarDeviceRow
                        key={d.code}
                        device={d}
                        selected={isSel}
                        pinned={isPin}
                        onSelect={() => {
                          setOnlyPinned(false);
                          setSelectedDeviceCode(d.code);
                          store.setNavPage("devices");
                        }}
                      />
                    );
                  })}
                  <button
                    type="button"
                    className={`uu-tree-item is-child ${activePage === "devices" && !onlyPinned && !selectedDeviceCode ? "active" : ""}`}
                    onClick={() => {
                      setOnlyPinned(false);
                      setSelectedDeviceCode(null);
                      store.setNavPage("devices");
                    }}
                  >
                    <SidebarNavBadgeIcon kind="allDevices" size={18} />
                    <span className="uu-tree-item-name">{t("uu.allDevices")}</span>
                    {totalDevicesCount > 0 && <span className="ws-nav-count">{totalDevicesCount}</span>}
                  </button>
                </div>
              )}
            </div>

            <div className="uu-tree-group">
              <button
                type="button"
                className="uu-tree-header"
                aria-expanded={remoteAssistOpen}
                onClick={() => setRemoteAssistOpen((v) => !v)}
              >
                <span className="uu-tree-header-label">
                  <IconAssist size={15} />
                  <span>{t("nav.remote")}</span>
                </span>
                <span className={`uu-tree-chev ${remoteAssistOpen ? "" : "collapsed"}`}>
                  <IconChevron size={13} />
                </span>
              </button>
              {remoteAssistOpen && (
                <div className="uu-tree-list">
                  <button
                    type="button"
                    className={`uu-tree-item is-child ${activePage === "remote" ? "active" : ""}`}
                    onClick={() => {
                      setSelectedDeviceCode(null);
                      store.setNavPage("remote");
                    }}
                  >
                    <SidebarNavBadgeIcon kind="assist" size={18} />
                    <span className="uu-tree-item-name">{t("uu.startAssist")}</span>
                    {controlledCount > 0 && <span className="ws-nav-count">{controlledCount}</span>}
                  </button>
                  <button
                    type="button"
                    className={`uu-tree-item is-child ${activePage === "devices" && onlyPinned && !selectedDeviceCode ? "active" : ""}`}
                    onClick={() => {
                      setSelectedDeviceCode(null);
                      setOnlyPinned(true);
                      store.setNavPage("devices");
                    }}
                  >
                    <SidebarNavBadgeIcon kind="favorite" size={18} />
                    <span className="uu-tree-item-name">{t("uu.favorites")}</span>
                    {favoriteCount > 0 && <span className="ws-nav-count">{favoriteCount}</span>}
                  </button>
                </div>
              )}
            </div>

            {hasDrop && (
              <button
                type="button"
                className={`uu-tree-item is-root ${activePage === "drop" ? "active" : ""}`}
                onClick={() => {
                  setSelectedDeviceCode(null);
                  store.setNavPage("drop");
                }}
              >
                <IconTransfer size={15} />
                <span className="uu-tree-item-name">{t("nav.drop")}</span>
                {dropOfferBadge && <span className="st-nav-dot" />}
              </button>
            )}
          </div>
        )}

        {!IOS && sidebarMode === "expanded" && (
          <div className="uu-sidebar-settings-foot">
            <button
              type="button"
              className={`uu-tree-item is-root uu-sidebar-settings-btn ${activePage === "settings" ? "active" : ""}`}
              onClick={() => {
                setSelectedDeviceCode(null);
                store.setNavPage("settings");
              }}
            >
              <IconSettings size={15} />
              <span className="uu-tree-item-name">{t("uu.settingsNav")}</span>
              {hasUpdateBadge && <span className="st-nav-dot" />}
            </button>
          </div>
        )}

        <nav className={`ws-nav-group ${!IOS && sidebarMode === "expanded" ? "uu-desktop-tree-hidden" : ""}`} aria-label={t("nav.sectionMain")}>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`ws-nav-item ${item.id === "settings" ? "ws-nav-bottom" : ""} ${activePage === item.id ? "active" : ""}`}
              aria-label={item.label}
              title={item.label}
              aria-current={activePage === item.id ? "page" : undefined}
              onClick={() => {
                triggerIosHaptic("light");
                setSelectedDeviceCode(null);
                if (item.id === "devices") setOnlyPinned(false);
                store.setNavPage(item.id);
              }}
            >
              <span className="ws-nav-icon">{item.icon}</span>
              <span className="ws-nav-label">{item.label}</span>
              <span className="ws-nav-short" aria-hidden="true">{t(`nav.short.${item.id}`)}</span>
              {item.badge != null && <span className="ws-nav-count">{item.badge}</span>}
              {item.dot && <span className="st-nav-dot" />}
            </button>
          ))}
        </nav>

        {(IOS || sidebarMode === "compact" || !(account?.enabled && account.loggedIn)) && (
          <div className="ws-sidebar-foot">
            {account?.enabled && account.loggedIn ? (
              <button
                type="button"
                className={`ws-status-card ws-profile-card ${status}`}
                onClick={() => store.openSettings("sync")}
                title={`${maskedPhone} · ${t(`server.short.${status}`)}`}
              >
                <span className="ws-account-avatar">
                  <IconUserCircle size={16} />
                  <span className={`ws-avatar-dot ${status === "connected" ? "live" : status === "connecting" ? "connecting" : "closed"}`} />
                </span>
                <div className="ws-status-text">
                  <div className="ws-status-line mono ellipsis">{maskedPhone || t("settings.tab.account")}</div>
                  <div className="ws-status-sub ellipsis">
                    {t(`server.short.${status}`)}
                    {!app?.addressesLocked && app?.server ? ` · ${app.server}` : ""}
                  </div>
                </div>
              </button>
            ) : app?.addressesLocked ? (
              <div className={`ws-status-card ${status}`} style={{ cursor: "default" }} title={t(`server.short.${status}`)}>
                <span className={`dot ${status === "connected" ? "live" : status === "connecting" ? "connecting" : "closed"}`} />
                <div className="ws-status-text">
                  <div className="ws-status-line">{t(`server.short.${status}`)}</div>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className={`ws-status-card ${status}`}
                onClick={() => store.openSettings("server")}
                title={app?.server || t("server.title")}
              >
                <span className={`dot ${status === "connected" ? "live" : status === "connecting" ? "connecting" : "closed"}`} />
                <div className="ws-status-text">
                  <div className="ws-status-line">{t(`server.short.${status}`)}</div>
                  <div className="ws-status-sub mono ellipsis">{app?.server || t("server.unconfigured")}</div>
                </div>
              </button>
            )}
          </div>
        )}
      </aside>

      <div className="ws-stage">
        {IOS && <PhoneSessionList />}
        {activePage === "remote" && <RemotePage leadingAction={sidebarRestoreBtn} />}
        {activePage === "devices" && (
          <DevicesPage
            leadingAction={sidebarRestoreBtn}
            onlyPinned={onlyPinned}
            selectedDevice={selectedDevice}
            pinned={selectedDevice ? pinnedSet.has(`dev:${selectedDevice.code}`) : false}
            onClearSelected={() => setSelectedDeviceCode(null)}
            onSelectDevice={(code) => setSelectedDeviceCode(code)}
            onTogglePin={(code) => togglePinnedKey(`dev:${code}`)}
          />
        )}
        {activePage === "drop" && <DropPage leadingAction={sidebarRestoreBtn} />}
        {activePage === "share" && <SharePage leadingAction={sidebarRestoreBtn} />}
        {activePage === "settings" && <SettingsPage leadingAction={sidebarRestoreBtn} />}
      </div>
    </div>
  );
}

function PageShell({
  title,
  titleNode,
  leadingAction,
  actions,
  subnav,
  children,
}: {
  title: string;
  titleNode?: ReactNode;
  leadingAction?: ReactNode;
  actions?: ReactNode;
  subnav?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="ws-page">
      <div className="ws-page-inner">
        <header className="ws-page-head">
          <div className="ws-page-head-left">
            {leadingAction}
            <div className="ws-page-head-text">
              {titleNode ?? <h1>{title}</h1>}
            </div>
          </div>
          {actions && <div className="ws-page-actions">{actions}</div>}
        </header>
        {subnav}
        {children}
      </div>
    </div>
  );
}

function RemotePage({ leadingAction }: { leadingAction?: ReactNode }) {
  const t = useT();
  const [scanRequest, setScanRequest] = useState(0);
  const busy = useStore((s) => !!s.draft?.busy);
  const status = useStore(serverStatus);
  const app = useStore((s) => s.app);
  if (IOS) {
    return (
      <PageShell
        title="云枢"
        titleNode={
          <div className="ios-brand-header">
            <Logo size={28} />
            <h1>云枢</h1>
          </div>
        }
        actions={
          <div className="ios-header-actions">
            <button
              type="button"
              className="icon-btn ios-qr-scan-btn"
              title={t("qr.scanBtn")}
              aria-label={t("qr.scanBtn")}
              onClick={() => void scanAndApplyIosQr()}
            >
              <IconQr size={19} />
            </button>
            <button
              type="button"
              className={`nt-status-pill ${status}`}
              onClick={() => {
                if (!app?.addressesLocked) store.openSettings("server");
              }}
            >
              <span className={`dot ${status === "connected" ? "live" : status === "connecting" ? "connecting" : "closed"}`} />
              <span>{t(`server.short.${status}`)}</span>
            </button>
          </div>
        }
      >
        <ConnectView scanRequest={scanRequest} />
      </PageShell>
    );
  }
  return (
    <PageShell
      title={t("nav.remote")}
      leadingAction={leadingAction}
      actions={
        <button type="button" className="btn btn-sm btn-tonal discover-action" disabled={busy}
          onClick={() => setScanRequest((n) => n + 1)}>
          <IconSearch size={15} />{t("connect.discover")}
        </button>
      }
    >
      <ConnectView scanRequest={scanRequest} />
    </PageShell>
  );
}

function ThisPcHeroStrip() {
  const t = useT();
  const app = useStore((s) => s.app);
  const tray = useStore((s) => s.tray);
  if (IOS || api.kind !== "desktop" || !tray || (!tray.showsHost && !tray.serviceMode)) return null;

  const hostState =
    tray.serviceMode && !tray.serviceRunning
      ? "offline"
      : tray.hostServer.state === "connected"
        ? "connected"
        : tray.hostServer.state === "connecting"
          ? "connecting"
          : "offline";

  const statusText =
    tray.serviceMode && !tray.serviceRunning
      ? t("hostCard.serviceStopped")
      : hostState === "connected"
        ? t("hostCard.online")
        : tray.directPort
          ? t("hostCard.lanReady")
          : hostState === "connecting"
            ? t("hostCard.connecting")
            : t("hostCard.offline");

  return (
    <section className="uu-this-pc-strip" aria-label={t("devices.thisPcStrip")}>
      <div className="uu-this-pc-id">
        <span className={`uu-this-pc-icon ${hostState}`}>
          <IconMonitor size={17} />
        </span>
        <div className="uu-this-pc-meta">
          <div className="uu-this-pc-name-row">
            <span className="uu-this-pc-tag">{t("devices.thisPcStrip")}</span>
            <strong className="ellipsis">{app?.hostname || t("common.thisComputer")}</strong>
            <span className={`uu-this-pc-pill ${hostState}`}>
              <span className={`dot ${hostState === "connected" ? "live" : hostState === "connecting" ? "connecting" : "closed"}`} />
              <span>{statusText}</span>
            </span>
            {tray.controllerCount > 0 && (
              <span className="uu-this-pc-live">
                {t("hostCard.controlledBy", {
                  name: tray.controllerNames?.[0]?.trim() || String(tray.controllerCount),
                })}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="uu-this-pc-actions">
        {tray.serviceMode && !tray.serviceRunning ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void api.tray?.action("start_service")}>
            {t("tray.startService")}
          </button>
        ) : (
          <button
            type="button"
            className="chip-btn accent"
            onClick={() => store.setNavPage("remote")}
          >
            <IconBolt size={13} />
            <span>{t("hostCard.goAssist")}</span>
          </button>
        )}
      </div>
    </section>
  );
}

function SidebarDeviceRow({
  device,
  selected,
  pinned,
  onSelect,
}: {
  device: SavedDevice;
  selected: boolean;
  pinned: boolean;
  onSelect: () => void;
}) {
  const preview = useDevicePreview(device);
  const dotClass =
    preview.status === "online"
      ? "online"
      : preview.status === "locked"
        ? "locked"
        : "";
  const hw = inferDeviceKind(device.os, deviceTitle(device));
  const osLow = (device.os ?? "").toLowerCase();
  const sidebarOs: SidebarDeviceOs =
    hw === "tablet"
      ? "tablet"
      : hw === "phone"
        ? "phone"
        : osLow.includes("mac") || osLow.includes("darwin") || osLow.includes("ios")
          ? "mac"
          : osLow.includes("linux") || hw === "server"
            ? "linux"
            : "win";
  return (
    <button
      type="button"
      className={`uu-tree-item is-child is-device ${selected ? "active" : ""}`}
      title={deviceTitle(device)}
      onClick={onSelect}
    >
      {dotClass && <span className={`uu-tree-item-dot ${dotClass}`} aria-hidden="true" />}
      <SidebarDeviceIcon
        os={sidebarOs}
        online={preview.status === "online" || preview.status === "locked"}
        locked={preview.status === "locked"}
        size={19}
      />
      <span className="uu-tree-item-name">{deviceTitle(device)}</span>
      {pinned && (
        <span className="uu-tree-pin-btn" aria-hidden="true">
          <IconStar size={11} filled />
        </span>
      )}
    </button>
  );
}

function DeviceHeroView({
  device,
  pinned,
  disabled,
  showBack = false,
  leadingAction,
  onBack,
  onTogglePin,
  onOpen,
  onViewOnly,
  onDrop,
  onShare,
}: {
  device: SavedDevice;
  pinned: boolean;
  disabled: boolean;
  showBack?: boolean;
  leadingAction?: ReactNode;
  onBack: () => void;
  onTogglePin: () => void;
  onOpen: () => void;
  onViewOnly: () => void;
  onDrop: () => void;
  onShare: () => void;
}) {
  const t = useT();
  const preview = useDevicePreview(device);
  const activeSession = useStore((s) => s.sessions.find((x) => x.code === device.code) ?? null);
  const [tunnelTarget, setTunnelTarget] = useState<RemoteTarget | null>(null);
  const [terminalTarget, setTerminalTarget] = useState<RemoteTarget | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const kind = inferDeviceKind(device.os, deviceTitle(device));
  const osLow = (device.os ?? "").toLowerCase();
  const isIosDevice = osLow.includes("ios") || osLow.includes("iphone") || osLow.includes("ipad");
  const statusLabel =
    preview.status === "online"
      ? t("uu.heroStatusOnline")
      : preview.status === "locked"
        ? t("uu.heroStatusLocked")
        : t("uu.heroStatusOffline");
  const dotClass =
    preview.status === "online"
      ? "live"
      : preview.status === "locked"
        ? "connecting"
        : "closed";
  const lastSeenText = device.lastUsed ? relativeTime(device.lastUsed, Date.now(), getLang()) : "—";

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest(".uu-hero-more-wrap")) setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDocClick);
    return () => window.removeEventListener("mousedown", onDocClick);
  }, [menuOpen]);

  return (
    <section className="uu-hero">
      <div className="uu-hero-head">
        {leadingAction}
        {showBack && (
          <button
            type="button"
            className="uu-hero-back-icon"
            aria-label={t("uu.backToAll")}
            onClick={onBack}
          >
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
        )}
        <span className="uu-hero-pill">
          <span className={`dot ${dotClass}`} />
          <span>{statusLabel}</span>
        </span>
        <h1 className="uu-hero-name">{deviceTitle(device)}</h1>
        <div className="uu-hero-more-wrap">
          <button
            type="button"
            className="uu-hero-more-btn"
            aria-label={t("devices.more")}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <IconMore size={18} />
          </button>
          {menuOpen && (
            <div className="uu-hero-menu" role="menu">
              <button
                type="button"
                className="uu-hero-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onTogglePin();
                }}
              >
                <IconStar size={14} filled={pinned} />
                <span>{t(pinned ? "uu.favoriteRemove" : "uu.favoriteAdd")}</span>
              </button>
              <button
                type="button"
                className="uu-hero-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onShare();
                }}
              >
                <IconQr size={14} />
                <span>{t("uu.heroShareQr")}</span>
              </button>
              <button
                type="button"
                className="uu-hero-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onBack();
                }}
              >
                <IconGrid size={14} />
                <span>{t("uu.backToAll")}</span>
              </button>
              <div className="uu-hero-menu-sep" />
              <div className="uu-hero-menu-meta">
                <span>{t("uu.heroPlatform")}</span>
                <span>{device.os || "—"}</span>
              </div>
              <div className="uu-hero-menu-meta">
                <span>{t("uu.heroLastSeen")}</span>
                <span>{lastSeenText}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {activeSession && (
        <div className="uu-hero-live-banner">
          <div className="uu-hero-live-left">
            <span className="uu-hero-live-badge">
              <span className="dot live" />
              <span>{t("uu.heroControlledBadge")}</span>
            </span>
            <span className="uu-hero-live-text">{t("uu.heroControlling")}</span>
          </div>
          <div className="uu-hero-live-actions">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => store.setView(activeSession.id)}
            >
              {t("uu.heroReturnSession")}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => closeTab(activeSession.id)}
            >
              {t("uu.heroDisconnect")}
            </button>
          </div>
        </div>
      )}

      <div className="uu-hero-card">
        <div
          className={`uu-hero-stage ${disabled ? "is-disabled" : ""}`}
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-label={t("uu.heroEnter")}
          onClick={() => {
            if (!disabled) onOpen();
          }}
          onKeyDown={(e) => {
            if (!disabled && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              onOpen();
            }
          }}
        >
          {preview.imageUrl ? (
            <img src={preview.imageUrl} alt={deviceTitle(device)} />
          ) : (
            <DeviceArtwork kind={kind} live={preview.status === "online"} />
          )}
          <button
            type="button"
            className="uu-hero-enter-pill"
            disabled={disabled}
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
          >
            <span>{t("uu.heroEnter")}</span>
            <IconArrowRight size={15} />
          </button>
        </div>

        <div className="uu-hero-toolbar">
          <button type="button" className="uu-hero-tool" onClick={onDrop}>
            <IconFolder size={15} />
            <span>{t("uu.heroFileTransfer")}</span>
          </button>
          <button type="button" className="uu-hero-tool" disabled={disabled} onClick={onViewOnly}>
            <IconEye size={15} />
            <span>{t("uu.heroWatchMode")}</span>
          </button>
          {!isIosDevice && (
            <button
              type="button"
              className="uu-hero-tool"
              disabled={disabled}
              onClick={() => setTerminalTarget(targetFromDevice(device))}
            >
              <IconTerminal size={15} />
              <span>{t("uu.heroTerminal")}</span>
            </button>
          )}
          {!isIosDevice && (
            <button
              type="button"
              className="uu-hero-tool"
              disabled={disabled}
              onClick={() => setTunnelTarget(targetFromDevice(device))}
            >
              <IconPlug size={15} />
              <span>{t("tunnel.shortTitle")}</span>
            </button>
          )}
          <button
            type="button"
            className="uu-hero-tool is-icon-only"
            title={t("uu.heroShareQr")}
            aria-label={t("uu.heroShareQr")}
            onClick={onShare}
          >
            <IconGrid size={16} />
          </button>
        </div>
      </div>

      <div className="uu-hero-foot">
        <h3 className="uu-hero-foot-title">{t("uu.heroDeviceInfo")}</h3>
        <div className="uu-hero-foot-card">
          <div className="uu-hero-meta">
            <div className="uu-hero-kv">
              <span className="uu-hero-k">{t("uu.heroPlatform")}</span>
              <span className="uu-hero-v">{device.os || "—"}</span>
            </div>
            <div className="uu-hero-kv">
              <span className="uu-hero-k">{t("uu.heroLastSeen")}</span>
              <span className="uu-hero-v">{lastSeenText}</span>
            </div>
          </div>
          <p className="uu-hero-hint">{t("uu.heroHint")}</p>
        </div>
      </div>

      {terminalTarget && (
        <RemoteTerminalModal
          target={terminalTarget}
          onClose={() => setTerminalTarget(null)}
        />
      )}
      {tunnelTarget && (
        <RemoteTunnelModal
          target={tunnelTarget}
          onClose={() => setTunnelTarget(null)}
        />
      )}
    </section>
  );
}

function DevicesPage({
  leadingAction,
  onlyPinned = false,
  selectedDevice = null,
  pinned = false,
  onClearSelected,
  onSelectDevice,
  onTogglePin,
}: {
  leadingAction?: ReactNode;
  onlyPinned?: boolean;
  selectedDevice?: SavedDevice | null;
  pinned?: boolean;
  onClearSelected?: () => void;
  onSelectDevice?: (code: string) => void;
  onTogglePin?: (code: string) => void;
}) {
  const t = useT();
  const app = useStore((s) => s.app);
  const draft = useStore((s) => s.draft);
  const decoders = useStore((s) => s.decoders);
  const status = useStore(serverStatus);

  const busy = draft?.busy ?? false;
  const preset = draft?.preset ?? "balanced";
  const codec = bestCodec(decoders);

  const openDevice = (d: SavedDevice) => void openSession(d.code, d.quality ?? presetSettings(preset, codec));
  const openDeviceViewOnly = (d: SavedDevice) =>
    void openSession(d.code, d.quality ?? presetSettings(preset, codec), { viewOnly: true });

  const shareDevice = (d: SavedDevice) => {
    try {
      const locked = !!app?.addressesLocked;
      const uri = formatDeviceInvite({
        code: d.code,
        name: deviceTitle(d),
        server: locked ? null : app?.activeServer || app?.server || null,
        fp: locked ? null : app?.serverFp || null,
      });
      store.openQrModal({
        title: t("qr.deviceTitle", { name: deviceTitle(d) }),
        subtitle: t("qr.deviceSubtitle"),
        uri,
      });
    } catch {
      // ignore invalid code
    }
  };

  if (IOS) {
    if (selectedDevice) {
      return (
        <div className="ws-page">
          <div className="ws-page-inner">
            <DeviceHeroView
              device={selectedDevice}
              pinned={pinned}
              disabled={busy}
              showBack
              onBack={() => onClearSelected?.()}
              onTogglePin={() => onTogglePin?.(selectedDevice.code)}
              onOpen={() => openDevice(selectedDevice)}
              onViewOnly={() => openDeviceViewOnly(selectedDevice)}
              onDrop={() => store.setNavPage("drop")}
              onShare={() => shareDevice(selectedDevice)}
            />
          </div>
        </div>
      );
    }
    return (
      <PageShell
        title={t("nav.devices")}
        titleNode={
          <div className="ios-brand-header">
            <Logo size={26} />
            <h1>{t("nav.devices")}</h1>
          </div>
        }
        actions={
          <div className="ios-header-actions">
            <button
              type="button"
              className="icon-btn ios-qr-scan-btn"
              title={t("qr.scanBtn")}
              aria-label={t("qr.scanBtn")}
              onClick={() => void scanAndApplyIosQr()}
            >
              <IconQr size={19} />
            </button>
            <button
              type="button"
              className={`nt-status-pill ${status}`}
              onClick={() => {
                if (!app?.addressesLocked) store.openSettings("server");
              }}
            >
              <span className={`dot ${status === "connected" ? "live" : status === "connecting" ? "connecting" : "closed"}`} />
              <span>{t(`server.short.${status}`)}</span>
            </button>
          </div>
        }
      >
        <MyDevices
          onOpen={openDevice}
          onSelect={(d) => onSelectDevice?.(d.code)}
          onViewOnly={openDeviceViewOnly}
          onShare={shareDevice}
          disabled={busy}
        />
      </PageShell>
    );
  }

  if (selectedDevice) {
    return (
      <div className="ws-page">
        <div className="ws-page-inner">
          <DeviceHeroView
            device={selectedDevice}
            pinned={pinned}
            disabled={busy}
            leadingAction={leadingAction}
            onBack={() => onClearSelected?.()}
            onTogglePin={() => onTogglePin?.(selectedDevice.code)}
            onOpen={() => openDevice(selectedDevice)}
            onViewOnly={() => openDeviceViewOnly(selectedDevice)}
            onDrop={() => store.setNavPage("drop")}
            onShare={() => shareDevice(selectedDevice)}
          />
        </div>
      </div>
    );
  }

  return (
    <PageShell
      title={onlyPinned ? t("uu.favorites") : t("nav.devices")}
      leadingAction={leadingAction}
    >
      <ThisPcHeroStrip />
      <MyDevices
        onOpen={openDevice}
        onSelect={(d) => onSelectDevice?.(d.code)}
        onViewOnly={openDeviceViewOnly}
        onShare={shareDevice}
        disabled={busy}
        onlyPinned={onlyPinned}
      />
    </PageShell>
  );
}

function SharePage({ leadingAction }: { leadingAction?: ReactNode }) {
  const t = useT();
  return (
    <PageShell title={t("nav.share")} leadingAction={leadingAction}>
      <IosScreenShare />
    </PageShell>
  );
}

type DropSubView = "quick" | "transfer" | "pair" | "settings";

function DropPage({ leadingAction }: { leadingAction?: ReactNode }) {
  const t = useT();
  const [subView, setSubView] = useState<DropSubView>("quick");

  return (
    <PageShell
      title={t("nav.drop")}
      leadingAction={leadingAction}
      subnav={
        <div className="ws-subtabs" role="tablist" aria-label={t("nav.drop")}>
          <button
            type="button"
            role="tab"
            aria-selected={subView === "quick"}
            className={`ws-subtab ${subView === "quick" ? "active" : ""}`}
            onClick={() => setSubView("quick")}
          >
            <IconDrop size={14} />
            <span>{t("dp.tabQuickDrop")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subView === "transfer"}
            className={`ws-subtab ${subView === "transfer" ? "active" : ""}`}
            onClick={() => setSubView("transfer")}
          >
            <IconDualPane size={14} />
            <span>{t("dp.tabDualPane")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subView === "pair"}
            className={`ws-subtab ${subView === "pair" ? "active" : ""}`}
            onClick={() => setSubView("pair")}
          >
            <IconQr size={14} />
            <span>{t("sd.tabPair")}</span>
          </button>
          {api.frame && <button
            type="button"
            role="tab"
            aria-selected={subView === "settings"}
            className={`ws-subtab ${subView === "settings" ? "active" : ""}`}
            onClick={() => setSubView("settings")}
          >
            <IconSettings size={14} />
            <span>{t("drop.inlineSettings")}</span>
          </button>}
        </div>
      }
      actions={
        IOS ? (
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => void scanAndApplyIosQr()}
          >
            <IconQr size={14} />
            <span>{t("qr.scanJoinRoom")}</span>
          </button>
        ) : undefined
      }
    >
      {subView === "settings" ? (
        <DropSettingsTab compactHeader />
      ) : (
        <EmbeddedDropPanel mode={subView} onSwitchMode={(m) => setSubView(m)} />
      )}
    </PageShell>
  );
}

interface SubTabItem {
  id: SettingsSection;
  label: string;
  icon: ReactNode;
  dot?: boolean;
  show: boolean;
}

function SettingsPage({ leadingAction }: { leadingAction?: ReactNode }) {
  const t = useT();
  const section = useStore((s) => s.settingsSection);
  const app = useStore((s) => s.app);
  const account = useStore((s) => s.account);
  const tray = useStore((s) => s.tray);
  const update = useStore((s) => s.update);
  const devicePreview = useStore((s) => s.devicePreview);
  const autoClipboardSync = useStore((s) => s.autoClipboardSync);
  const autoPrivacy = useStore((s) => s.autoPrivacy);
  const muteHostAudio = useStore((s) => s.muteHostAudio);
  const localCursor = useStore((s) => s.localCursor);
  const showStats = useStore((s) => s.showStats);
  const draftPreset = useStore((s) => s.draft?.preset ?? "balanced");
  const [searchQuery, setSearchQuery] = useState("");
  const web = api.kind === "web";
  const accountMode = !!(app?.authRequired || account?.enabled);

  const hasHost = !web && !!tray && (tray.showsHost || tray.serviceMode);
  const hasServer = !!app && !app.addressesLocked;
  const hasSync = !web && !!(api.webdav || accountMode || (!app?.addressesLocked && api.shareConfig));
  const hasUpdateBadge = !!(update?.enabled && update.state === "available");

  const searchHits = useMemo(
    () =>
      searchSettings(
        searchQuery,
        { isDesktop: !web && !IOS, hasHost, hasServer, hasSync },
        (k) => t(k as never),
      ),
    [searchQuery, web, hasHost, hasServer, hasSync, t],
  );

  const activeScenario = detectActiveScenario({
    preset: draftPreset,
    autoPrivacy,
    muteHostAudio,
    autoClipboardSync,
    lockOnEnd: tray?.lockOnEnd ?? null,
    preventSleep: tray?.preventSleep ?? null,
  });

  const applyScenario = (sc: SettingsScenarioSpec) => {
    store.patchDraft({ preset: sc.preset });
    store.setAutoClipboardSync(sc.autoClipboardSync);
    store.setMuteHostAudio(sc.muteHostAudio);
    setOfficePrivacy(sc.autoPrivacy);
    if (tray && tray.lockOnEnd !== null && tray.lockOnEnd !== sc.lockOnEnd) {
      void toggleHostPreference("lock_on_end");
    }
    if (tray && tray.preventSleep !== null && tray.preventSleep !== sc.preventSleep) {
      void toggleHostPreference("prevent_sleep");
    }
    const st = store.get();
    const live = st.sessions.filter((s) => s.state === "live" && !s.viewOnly);
    const nextQuality = presetSettings(sc.preset, bestCodec(st.decoders));
    for (const s of live) {
      s.setMuteHostAudio(sc.muteHostAudio);
      s.setClipboardSync(sc.autoClipboardSync);
      s.updateSettings(nextQuality);
      if (!sc.autoPrivacy && (s.officePrivacyRequested || s.privacyState === "on" || s.privacyState === "starting")) {
        s.setPrivacy(false);
      }
    }
    if (sc.autoPrivacy) {
      if (live.length === 1) live[0].requestOfficePrivacy();
      store.showToast(t(live.length > 1 ? "privacy.multipleSessions" : "privacy.presetApplied"), true);
    } else {
      store.showToast(t("settings.scenario.applied", { name: t(`settings.scenario.${sc.id}` as never) }), true);
    }
  };

  const runSearchAction = (item: SettingsSearchEntry) => {
    switch (item.action) {
      case "toggle_privacy": {
        const next = !autoPrivacy;
        setOfficePrivacy(next);
        if (next) {
          store.setMuteHostAudio(true);
          const live = store.get().sessions.filter((s) => s.state === "live" && !s.viewOnly);
          for (const s of live) s.setMuteHostAudio(true);
          if (live.length === 1) live[0].requestOfficePrivacy();
        }
        return;
      }
      case "toggle_mute_host_audio": {
        const next = !muteHostAudio;
        store.setMuteHostAudio(next);
        for (const s of store.get().sessions) {
          if (s.state === "live" && !s.viewOnly) s.setMuteHostAudio(next);
        }
        return;
      }
      case "toggle_device_preview": {
        const next = !devicePreview;
        store.setDevicePreview(next);
        if (!next) clearDevicePreviews();
        return;
      }
      case "toggle_clipboard": {
        const next = !autoClipboardSync;
        store.setAutoClipboardSync(next);
        for (const s of store.get().sessions) {
          if (s.state === "live" && !s.viewOnly) s.setClipboardSync(next);
        }
        return;
      }
      case "toggle_local_cursor":
        store.setLocalCursor(!localCursor);
        return;
      case "toggle_show_stats":
        store.setShowStats(!showStats);
        return;
      case "toggle_autostart":
        void api.tray?.action("autostart");
        return;
      case "toggle_lock_on_end":
        void toggleHostPreference("lock_on_end");
        return;
      case "toggle_prevent_sleep":
        void toggleHostPreference("prevent_sleep");
        return;
      case "jump_drop":
        store.setNavPage("drop");
        setSearchQuery("");
        return;
      default:
        store.setSettingsSection(item.section);
        setSearchQuery("");
    }
  };

  const searchToggleChecked = (item: SettingsSearchEntry): boolean | null => {
    switch (item.action) {
      case "toggle_privacy": return autoPrivacy;
      case "toggle_mute_host_audio": return muteHostAudio;
      case "toggle_device_preview": return devicePreview;
      case "toggle_clipboard": return autoClipboardSync;
      case "toggle_local_cursor": return localCursor;
      case "toggle_show_stats": return showStats;
      case "toggle_autostart": return tray?.autostart ?? null;
      case "toggle_lock_on_end": return tray?.lockOnEnd ?? null;
      case "toggle_prevent_sleep": return tray?.preventSleep ?? null;
      default: return null;
    }
  };

  const rawTabs: SubTabItem[] = [
    { id: "general", label: t("settings.tab.general"), icon: <IconSliders size={14} />, dot: hasUpdateBadge, show: true },
    { id: "host", label: t("settings.tab.host"), icon: <IconMonitor size={14} />, show: hasHost },
    { id: "server", label: t("settings.tab.server"), icon: <IconServer size={14} />, show: hasServer },
    {
      id: "sync",
      label: accountMode ? t("settings.tab.account") : t("settings.tab.sync"),
      icon: accountMode ? <IconUserCircle size={14} /> : <IconCloud size={14} />,
      show: hasSync,
    },
  ];
  const tabs = rawTabs.filter((x) => x.show);
  const activeSection: SettingsSection = tabs.some((x) => x.id === section) ? section : "general";
  const maskedPhone = account?.phone
    ? account.phone.replace(/^(\+86)(\d{3})\d{4}(\d{4})$/, "$1 $2****$3")
    : "";

  const searchResultsCard = (
    <div className="st-card">
      {searchHits.length === 0 ? (
        <div className="st-row muted small">{t("settings.searchEmpty")}</div>
      ) : (
        searchHits.map((item) => {
          const checked = searchToggleChecked(item);
          return (
            <div key={item.id} className="st-row">
              <div className="st-row-main">
                <span className="st-row-title">{t(item.titleKey as never)}</span>
                <span className="st-row-hint">{t(item.descKey as never)}</span>
              </div>
              {checked !== null ? (
                <input
                  type="checkbox"
                  className="switch"
                  checked={checked}
                  onChange={() => runSearchAction(item)}
                />
              ) : (
                <button type="button" className="btn btn-sm" onClick={() => runSearchAction(item)}>
                  前往
                </button>
              )}
            </div>
          );
        })
      )}
    </div>
  );

  const scenariosSection = (
    <section className="st-section">
      <div className="st-section-title">{t("settings.scenariosTitle")}</div>
      <div className="st-scenario-grid">
        {SETTINGS_SCENARIOS.map((sc) => {
          const active = activeScenario === sc.id;
          return (
            <button
              key={sc.id}
              type="button"
              className={`st-scenario-pill ${active ? "active" : ""}`}
              aria-pressed={active}
              onClick={() => applyScenario(sc)}
            >
              <div className="st-scenario-head">
                <strong>{t(`settings.scenario.${sc.id}` as never)}</strong>
                {active && <span className="st-scenario-badge">{t("settings.scenario.active")}</span>}
              </div>
              <span className="st-scenario-desc">{t(`settings.scenario.${sc.id}.desc` as never)}</span>
            </button>
          );
        })}
      </div>
      <div className="st-card">
        <label className="st-row">
          <span className="st-row-main">
            <span className="st-row-title">{t("privacy.auto")}</span>
            <span className="st-row-hint">{t("privacy.autoHint")}</span>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={autoPrivacy}
            onChange={(e) => {
              const on = e.target.checked;
              setOfficePrivacy(on);
              const live = store.get().sessions.filter((s) => s.state === "live" && !s.viewOnly);
              if (on) {
                store.setMuteHostAudio(true);
                for (const s of live) s.setMuteHostAudio(true);
                if (live.length === 1) live[0].requestOfficePrivacy();
              } else {
                for (const s of live) {
                  if (s.officePrivacyRequested || s.privacyState === "on" || s.privacyState === "starting") {
                    s.setPrivacy(false);
                  }
                }
              }
            }}
          />
        </label>
        <label className="st-row">
          <span className="st-row-main">
            <span className="st-row-title">{t("session.muteHostAudio")}</span>
            <span className="st-row-hint">{t("session.muteHostAudioHint")}</span>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={muteHostAudio}
            onChange={(e) => {
              const on = e.target.checked;
              store.setMuteHostAudio(on);
              for (const s of store.get().sessions) {
                if (s.state === "live" && !s.viewOnly) s.setMuteHostAudio(on);
              }
            }}
          />
        </label>
        <label className="st-row">
          <span className="st-row-main">
            <span className="st-row-title">{t("session.showStats")}</span>
            <span className="st-row-hint">{t("session.showStatsHint")}</span>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={showStats}
            onChange={(e) => store.setShowStats(e.target.checked)}
          />
        </label>
        <label className="st-row">
          <span className="st-row-main">
            <span className="st-row-title">{t("session.localCursor")}</span>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={localCursor}
            onChange={(e) => store.setLocalCursor(e.target.checked)}
          />
        </label>
      </div>
    </section>
  );

  if (!IOS) {
    return (
      <div className="ws-page uu-settings-page">
        <div className="ws-page-inner uu-settings-inner">
          <div className="uu-settings-head">
            <div className="ws-page-head-left">
              {leadingAction}
              <h1>{t("settings.title")}</h1>
            </div>
            <label className="ds-settings-search uu-settings-search">
              <IconSearch size={14} />
              <input
                value={searchQuery}
                placeholder={t("settings.searchPlaceholder")}
                aria-label={t("settings.searchPlaceholder")}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && setSearchQuery("")}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="ds-search-clear"
                  aria-label={t("connect.clear")}
                  onClick={() => setSearchQuery("")}
                >
                  <IconClose size={12} />
                </button>
              )}
            </label>
          </div>

          <div className="uu-settings-tabs" role="tablist" aria-label={t("settings.title")}>
            {tabs.map((tab) => {
              const active = !searchQuery.trim() && activeSection === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`uu-settings-tab ${active ? "active" : ""}`}
                  onClick={() => {
                    setSearchQuery("");
                    store.setSettingsSection(tab.id);
                  }}
                >
                  <span>{tab.label}</span>
                  {tab.dot && <span className="st-nav-dot" />}
                </button>
              );
            })}
          </div>

          <main className="uu-settings-body">
            {searchQuery.trim() ? (
              <>
                <div className="ds-settings-pane-head">
                  <div>
                    <h2>{t("settings.searchResults", { count: searchHits.length })}</h2>
                    <p>{searchQuery.trim()}</p>
                  </div>
                  <button type="button" className="btn btn-sm" onClick={() => setSearchQuery("")}>
                    {t("connect.clear")}
                  </button>
                </div>
                {searchResultsCard}
              </>
            ) : (
              <>
                {activeSection === "general" && (
                  <div className="st-stack">
                    {scenariosSection}
                    <GeneralSettingsTab onClose={() => store.setNavPage("remote")} />
                    {update?.enabled && api.updates && (
                      <section className="st-section">
                        <div className="st-section-title">{t("settings.tab.updates")}</div>
                        <UpdateSettingsTab />
                      </section>
                    )}
                  </div>
                )}
                {activeSection === "host" && <HostSettingsTab />}
                {activeSection === "server" && <ServerSettingsTab />}
                {activeSection === "sync" && <SyncSettingsTab />}
              </>
            )}
          </main>
        </div>
      </div>
    );
  }

  if (accountMode && activeSection === "sync") {
    return (
      <PageShell
        key="account"
        title={t("settings.tab.account")}
        leadingAction={
          <button type="button" className="btn btn-tonal ios-account-back" onClick={() => store.setSettingsSection("general")}>
            <IconChevron size={16} style={{ transform: "rotate(90deg)" }} />
            {t("action.back")}
          </button>
        }
      >
        <div className="st-settings-wrap">
          <SyncSettingsTab />
        </div>
      </PageShell>
    );
  }

  const settingsTabs = accountMode ? tabs.filter((tab) => tab.id !== "sync") : tabs;
  return (
    <PageShell
      title={t("settings.title")}
      leadingAction={leadingAction}
      actions={accountMode && account?.loggedIn && (
        <button type="button" className="btn btn-sm btn-tonal" onClick={() => void scanAndApplyIosQr()}>
          <IconQr size={14} />
          <span>{t("qr.scanLoginPc")}</span>
        </button>
      )}
      subnav={
        settingsTabs.length > 1 ? (
          <div className="ws-subtabs" role="tablist" aria-label={t("settings.title")}>
            {settingsTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeSection === tab.id}
                className={`ws-subtab ${activeSection === tab.id ? "active" : ""}`}
                onClick={() => store.setSettingsSection(tab.id)}
              >
                {tab.icon}
                <span>{tab.label}</span>
                {tab.dot && <span className="st-nav-dot" />}
              </button>
            ))}
          </div>
        ) : undefined
      }
    >
      <div className="st-settings-wrap">
        {activeSection === "general" && (
          <div className="st-stack">
            {accountMode && hasSync && (
              <div className="st-card">
                <button type="button" className="st-row ios-account-link" onClick={() => store.setSettingsSection("sync")}>
                  <IconUserCircle size={20} />
                  <span className="st-row-main">
                    <span className="st-row-title">{t("settings.tab.account")}</span>
                    {account?.loggedIn && maskedPhone && <span className="st-row-hint mono ellipsis">{maskedPhone}</span>}
                  </span>
                  <IconChevron size={16} style={{ transform: "rotate(-90deg)" }} />
                </button>
              </div>
            )}
            {update?.enabled && api.updates && (
              <section className="st-section">
                <div className="st-section-title">{t("settings.tab.updates")}</div>
                <UpdateSettingsTab />
              </section>
            )}
            <GeneralSettingsTab onClose={() => store.setNavPage("remote")} />
          </div>
        )}
        {activeSection === "host" && <HostSettingsTab />}
        {activeSection === "server" && <ServerSettingsTab />}
        {activeSection === "sync" && <SyncSettingsTab />}
      </div>
    </PageShell>
  );
}
