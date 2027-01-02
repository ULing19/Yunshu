import { useMemo, useState, type ReactNode } from "react";
import { openHostQrModal, openSession, setOfficePrivacy, toggleHostPreference } from "../lib/actions";
import { api, type SavedDevice } from "../lib/api";
import { bestCodec } from "../lib/codec";
import { clearDevicePreviews } from "../lib/devicePreview";
import { deviceTitle } from "../lib/devices";
import { getLang, useT } from "../lib/i18n";
import { IOS } from "../lib/ios";
import { triggerIosHaptic, writeIosClipboard } from "../lib/download";
import { scanAndApplyIosQr } from "../lib/inviteDispatch";
import { PhoneSessionList } from "./PhoneSessionControls";
import { presetSettings } from "../lib/presets";
import { formatDeviceInvite } from "../lib/qrInvite";
import { formatHostShareText } from "../lib/quickParse";
import {
  detectActiveScenario,
  searchSettings,
  SETTINGS_SCENARIOS,
  type SettingsScenarioSpec,
  type SettingsSearchEntry,
} from "../lib/settingsSearch";
import { serverStatus, store, useRemoteDevices, useStore, type NavPage, type SettingsSection } from "../lib/store";
import {
  CopyButton,
  DropSettingsTab,
  GeneralSettingsTab,
  HostSettingsTab,
  ServerSettingsTab,
  SyncSettingsTab,
  UpdateSettingsTab,
} from "./AppMenu";
import { ConnectView, MyDevices } from "./ConnectView";
import { IosScreenShare } from "./IosScreenShare";
import { formatCode6 } from "./PairingCode";
import { EmbeddedDropPanel } from "./ScanDropWindow";
import { useSshStore } from "../lib/sshClient";
import {
  IconBolt,
  IconClipboard,
  IconClose,
  IconCloud,
  IconDrop,
  IconFolder,
  IconGrid,
  IconMonitor,
  IconQr,
  IconSearch,
  IconServer,
  IconSettings,
  IconShield,
} from "./Icons";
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
      icon: <IconDrop size={17} />,
      dot: dropOfferBadge,
      show: hasDrop,
    },
    {
      id: "share",
      label: t("nav.share"),
      icon: <IconMonitor size={17} />,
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

  const versionKey = web ? "menu.versionWeb" : api.frame ? "menu.versionBoth" : "menu.version";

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
          <Logo size={26} />
          <div className="ws-brand-meta" data-tauri-drag-region>
            <div className="ws-brand-name" data-tauri-drag-region>
              <span>云枢</span>
              <span className="ws-brand-badge">P2P</span>
            </div>
            <div className="ws-brand-ver" data-tauri-drag-region>{t(versionKey, { version: app?.version ?? "—" })}</div>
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

        <nav className="ws-nav-group" aria-label={t("nav.sectionMain")}>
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

        <div className="ws-sidebar-foot">
          {account?.enabled && account.loggedIn ? (
            <button
              type="button"
              className={`ws-status-card ws-profile-card ${status}`}
              onClick={() => store.openSettings("sync")}
              title={`${maskedPhone} · ${t(`server.short.${status}`)}`}
            >
              <span className="ws-account-avatar">
                <IconShield size={14} />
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
      </aside>

      <div className="ws-stage">
        {IOS && <PhoneSessionList />}
        {activePage === "remote" && <RemotePage leadingAction={sidebarRestoreBtn} />}
        {activePage === "devices" && <DevicesPage leadingAction={sidebarRestoreBtn} />}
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
          {tray.hostCode !== null && (
            <div className="uu-this-pc-codes">
              <span className="uu-this-pc-kv">
                <span className="muted">{t("hostCard.code")}</span>
                <code className="mono uu-this-pc-code">{formatCode6(tray.hostCode)}</code>
                <CopyButton text={String(tray.hostCode).padStart(6, "0")} compact />
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="uu-this-pc-actions">
        {tray.serviceMode && !tray.serviceRunning ? (
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void api.tray?.action("start_service")}>
            {t("tray.startService")}
          </button>
        ) : (
          tray.hostCode !== null && (
            <>
              <button
                type="button"
                className="chip-btn"
                title={t("quick.copyInvite")}
                onClick={() => {
                  const shareText = formatHostShareText({
                    hostCode: tray.hostCode,
                    directAddr: tray.directAddrs?.[0] ?? app?.directAddrs?.[0] ?? null,
                    pairing: null,
                    online: hostState === "connected",
                    lang: getLang(),
                  });
                  if (shareText) {
                    void writeIosClipboard(shareText).then(() => store.showToast(t("quick.inviteCopied"), true));
                  }
                }}
              >
                <IconClipboard size={13} />
                <span>{t("quick.copyInvite")}</span>
              </button>
              <button
                type="button"
                className="chip-btn accent"
                title={t("qr.hostTitle")}
                onClick={() => void openHostQrModal()}
              >
                <IconQr size={13} />
                <span>{t("qr.shareHostBtn")}</span>
              </button>
            </>
          )
        )}
      </div>
    </section>
  );
}

function DevicesPage({ leadingAction }: { leadingAction?: ReactNode }) {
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
        <MyDevices onOpen={openDevice} onViewOnly={openDeviceViewOnly} onShare={shareDevice} disabled={busy} />
      </PageShell>
    );
  }

  return (
    <PageShell
      title={t("nav.devices")}
      leadingAction={leadingAction}
      actions={
        <button type="button" className="btn btn-sm btn-primary" onClick={() => store.setNavPage("remote")}>
          <IconBolt size={14} />
          <span>{t("nav.remote")}</span>
        </button>
      }
    >
      <ThisPcHeroStrip />
      <MyDevices onOpen={openDevice} onViewOnly={openDeviceViewOnly} onShare={shareDevice} disabled={busy} />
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
            <IconFolder size={14} />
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
    { id: "general", label: t("settings.tab.general"), icon: <IconSettings size={14} />, dot: hasUpdateBadge, show: true },
    { id: "host", label: t("settings.tab.host"), icon: <IconShield size={14} />, show: hasHost },
    { id: "server", label: t("settings.tab.server"), icon: <IconServer size={14} />, show: hasServer },
    {
      id: "sync",
      label: accountMode ? t("settings.tab.account") : t("settings.tab.sync"),
      icon: accountMode ? <IconShield size={14} /> : <IconCloud size={14} />,
      show: hasSync,
    },
  ];
  const tabs = rawTabs.filter((x) => x.show);
  const activeSection: SettingsSection = tabs.some((x) => x.id === section) ? section : "general";

  const activeTabMeta = tabs.find((x) => x.id === activeSection) ?? tabs[0];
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
      <div className="ws-page">
        <div className="ws-page-inner">
          <div className="ds-settings-shell">
            <aside className="ds-settings-rail" aria-label={t("settings.title")}>
              <div className="ds-settings-rail-head">
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  {leadingAction}
                  <h1>{t("settings.title")}</h1>
                </div>
              </div>

              <label className="ds-settings-search">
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

              <nav className="ds-nav-list" role="tablist" aria-label={t("settings.title")}>
                {tabs.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={!searchQuery.trim() && activeSection === tab.id}
                    className={`ds-nav-btn ${!searchQuery.trim() && activeSection === tab.id ? "active" : ""}`}
                    onClick={() => {
                      setSearchQuery("");
                      store.setSettingsSection(tab.id);
                    }}
                  >
                    {tab.icon}
                    <span className="ws-nav-label">{tab.label}</span>
                    {tab.dot && <span className="st-nav-dot" />}
                  </button>
                ))}
              </nav>

              {accountMode && account?.loggedIn && hasSync && (
                <button
                  type="button"
                  className="ds-rail-account"
                  onClick={() => {
                    setSearchQuery("");
                    store.setSettingsSection("sync");
                  }}
                >
                  <span className="ws-account-avatar">
                    <IconShield size={13} />
                  </span>
                  <div className="ds-rail-account-meta">
                    <strong className="mono ellipsis">{maskedPhone || t("settings.tab.account")}</strong>
                    <span className="ellipsis">{app?.hostname || t("settings.tab.account")}</span>
                  </div>
                </button>
              )}
            </aside>

            <main className="ds-settings-main">
              <div className="ds-settings-content">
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
                    <div className="ds-settings-pane-head">
                      <div>
                        <h2>{activeTabMeta?.label ?? t("settings.title")}</h2>
                        <p>{t(`settings.desc.${activeSection}` as never)}</p>
                      </div>
                    </div>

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
              </div>
            </main>
          </div>
        </div>
      </div>
    );
  }

  return (
    <PageShell
      title={t("settings.title")}
      leadingAction={leadingAction}
      subnav={
        tabs.length > 1 ? (
          <div className="ws-subtabs" role="tablist" aria-label={t("settings.title")}>
            {tabs.map((tab) => (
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
        {accountMode && account?.loggedIn && (
          <section className="uu-profile-hero" aria-label={t("settings.tab.account")}>
            <div className="uu-profile-hero-left">
              <span className="uu-profile-hero-avatar">
                <IconShield size={20} />
              </span>
              <div className="uu-profile-hero-meta">
                <strong className="mono ellipsis">{maskedPhone}</strong>
                <span className="muted small">
                  {t("settings.tab.account")}
                  {app?.hostname ? ` · ${app.hostname}` : ""}
                </span>
              </div>
            </div>
            <div className="uu-profile-hero-actions">
              <button
                type="button"
                className="btn btn-sm btn-tonal"
                onClick={() => void scanAndApplyIosQr()}
              >
                <IconQr size={14} />
                <span>{t("qr.scanLoginPc")}</span>
              </button>
              {activeSection !== "sync" && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => store.setSettingsSection("sync")}
                >
                  <span>{t("settings.tab.account")}</span>
                </button>
              )}
            </div>
          </section>
        )}
        {activeSection === "general" && (
          <div className="st-stack">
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
