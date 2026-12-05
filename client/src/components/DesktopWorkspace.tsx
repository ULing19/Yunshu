// 桌面端左侧边栏多页工作台（参考 UU 远程的清晰功能分区 + FlClash 的左侧极简玻璃导航）：
// - 常用功能：远程控制（直连+本机卡片+最近设备）、我的设备（全量矩阵+搜索管理）、文件快传（独立快传配置与浮窗唤起）、本机被控（控制码/配对/安全）
// - 配置与进阶：常规设置（语言/启动/更新/运行控制）、专业设置（多节点服务器/WebDAV 云同步/配置分享）
// 新手默认停留在「远程控制」即可一键开用；高手点击「专业设置」即可精细掌控所有底层项。
import { useState, type ReactNode } from "react";
import { openSession } from "../lib/actions";
import { api, type SavedDevice } from "../lib/api";
import { bestCodec } from "../lib/codec";
import { deviceTitle } from "../lib/devices";
import { useT } from "../lib/i18n";
import { OS } from "../lib/platform";
import { presetSettings } from "../lib/presets";
import { formatDeviceInvite } from "../lib/qrInvite";
import { serverStatus, store, useStore, type NavPage } from "../lib/store";
import {
  DropSettingsTab,
  GeneralSettingsTab,
  HostSettingsTab,
  ServerSettingsTab,
  SyncSettingsTab,
  UpdateSettingsTab,
} from "./AppMenu";
import { ConnectView, MyDevices } from "./ConnectView";
import { EmbeddedDropPanel } from "./ScanDropWindow";
import {
  IconBolt,
  IconDrop,
  IconGrid,
  IconMonitor,
  IconSettings,
  IconShield,
  IconSliders,
} from "./Icons";
import { Logo } from "./Logo";

interface NavItem {
  id: NavPage;
  label: string;
  icon: ReactNode;
  badge?: string | number | null;
  dot?: boolean;
  pro?: boolean;
  show: boolean;
}

export function DesktopWorkspace() {
  const t = useT();
  const navPage = useStore((s) => s.navPage);
  const app = useStore((s) => s.app);
  const tray = useStore((s) => s.tray);
  const devices = useStore((s) => s.devices);
  const update = useStore((s) => s.update);
  const status = useStore(serverStatus);
  const web = api.kind === "web";

  const hasHost = !web && !!tray && (tray.showsHost || tray.serviceMode);
  const hasDrop = !web && !!api.scandrop;
  const hasUpdateBadge = !!(update?.enabled && update.state === "available");

  const rawMainItems: NavItem[] = [
    {
      id: "remote",
      label: t("nav.remote"),
      icon: <IconBolt size={17} />,
      show: true,
    },
    {
      id: "devices",
      label: t("nav.devices"),
      icon: <IconGrid size={17} />,
      badge: devices.length > 0 ? devices.length : null,
      show: true,
    },
    {
      id: "drop",
      label: t("nav.drop"),
      icon: <IconDrop size={17} />,
      show: hasDrop,
    },
    {
      id: "host",
      label: t("nav.host"),
      icon: <IconShield size={17} />,
      badge: tray && tray.controllerCount > 0 ? tray.controllerCount : null,
      show: hasHost,
    },
  ];
  const mainItems = rawMainItems.filter((x) => x.show);

  const rawManageItems: NavItem[] = [
    {
      id: "settings",
      label: t("nav.settings"),
      icon: <IconSettings size={17} />,
      dot: hasUpdateBadge,
      show: true,
    },
    {
      id: "pro",
      label: t("nav.pro"),
      icon: <IconSliders size={17} />,
      pro: true,
      show: !web || !!app,
    },
  ];
  const manageItems = rawManageItems.filter((x) => x.show);

  const allItems = [...mainItems, ...manageItems];
  const activePage: NavPage = allItems.some((x) => x.id === navPage) ? navPage : "remote";

  const versionKey = web ? "menu.versionWeb" : OS === "win" ? "menu.versionBoth" : "menu.version";

  return (
    <div className="ws-shell">
      <aside className="ws-sidebar" aria-label="Workspace navigation">
        <div className="ws-brand">
          <Logo size={30} />
          <div className="ws-brand-meta">
            <div className="ws-brand-name">Airhand</div>
            <div className="ws-brand-ver">{t(versionKey, { version: app?.version ?? "—" })}</div>
          </div>
        </div>

        <div className="ws-nav-group">
          <div className="ws-nav-title">{t("nav.sectionMain")}</div>
          {mainItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`ws-nav-item ${activePage === item.id ? "active" : ""}`}
              aria-current={activePage === item.id ? "page" : undefined}
              onClick={() => store.setNavPage(item.id)}
            >
              <span className="ws-nav-icon">{item.icon}</span>
              <span className="ws-nav-label">{item.label}</span>
              {item.badge != null && <span className="ws-nav-count">{item.badge}</span>}
            </button>
          ))}
        </div>

        <div className="ws-nav-group">
          <div className="ws-nav-title">{t("nav.sectionManage")}</div>
          {manageItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`ws-nav-item ${activePage === item.id ? "active" : ""}`}
              aria-current={activePage === item.id ? "page" : undefined}
              onClick={() => store.setNavPage(item.id)}
            >
              <span className="ws-nav-icon">{item.icon}</span>
              <span className="ws-nav-label">{item.label}</span>
              {item.pro && <span className="ws-pro-pill">{t("nav.proBadge")}</span>}
              {item.dot && <span className="st-nav-dot" />}
            </button>
          ))}
        </div>

        <div className="ws-sidebar-foot">
          <button
            type="button"
            className={`ws-status-card ${status}`}
            onClick={() => store.setNavPage("pro")}
            title={app?.server || t("server.title")}
          >
            <span className={`dot ${status === "connected" ? "live" : status === "connecting" ? "connecting" : "closed"}`} />
            <div className="ws-status-text">
              <div className="ws-status-line">{t(`server.short.${status}`)}</div>
              <div className="ws-status-sub mono ellipsis">{app?.server || t("server.unconfigured")}</div>
            </div>
          </button>
        </div>
      </aside>

      <div className="ws-stage">
        {activePage === "remote" && <ConnectView />}
        {activePage === "devices" && <DevicesPage />}
        {activePage === "drop" && <DropPage />}
        {activePage === "host" && <HostPage />}
        {activePage === "settings" && <SettingsPage />}
        {activePage === "pro" && <ProPage />}
      </div>
    </div>
  );
}

function PageShell({ title, subtitle, actions, children }: { title: string; subtitle: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="ws-page">
      <div className="ws-page-inner">
        <header className="ws-page-head">
          <div className="ws-page-head-text">
            <h1>{title}</h1>
            <p className="muted small">{subtitle}</p>
          </div>
          {actions && <div className="ws-page-actions">{actions}</div>}
        </header>
        {children}
      </div>
    </div>
  );
}

function DevicesPage() {
  const t = useT();
  const app = useStore((s) => s.app);
  const draft = useStore((s) => s.draft);
  const server = useStore((s) => s.server);
  const decoders = useStore((s) => s.decoders);

  const online = server.state === "connected";
  const busy = draft?.busy ?? false;
  const preset = draft?.preset ?? "balanced";
  const codec = bestCodec(decoders);

  const openDevice = (d: SavedDevice) => void openSession(d.code, d.quality ?? presetSettings(preset, codec));

  const shareDevice = (d: SavedDevice) => {
    try {
      const uri = formatDeviceInvite({
        code: d.code,
        name: deviceTitle(d),
        server: app?.activeServer || app?.server || null,
        fp: app?.serverFp || null,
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

  return (
    <PageShell
      title={t("nav.devices")}
      subtitle={t("nav.devicesSub")}
      actions={
        <button type="button" className="btn btn-sm btn-primary" onClick={() => store.setNavPage("remote")}>
          <IconBolt size={14} />
          <span>{t("tabs.new")}</span>
        </button>
      }
    >
      <MyDevices onOpen={openDevice} onShare={shareDevice} disabled={busy || !online} />
    </PageShell>
  );
}

function DropPage() {
  const t = useT();
  const [showSettings, setShowSettings] = useState(false);
  return (
    <PageShell
      title={t("nav.drop")}
      subtitle={t("nav.dropSub")}
      actions={
        <>
          <button
            type="button"
            className={`btn btn-sm ${showSettings ? "btn-primary" : ""}`}
            onClick={() => setShowSettings((v) => !v)}
          >
            <IconSettings size={14} />
            <span>{t("drop.inlineSettings")}</span>
          </button>
          {api.scandrop && (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => void api.scandrop?.openWindow().catch(() => {})}
            >
              <IconDrop size={14} />
              <span>{t("nav.openDropFloat")}</span>
            </button>
          )}
        </>
      }
    >
      <EmbeddedDropPanel />
      {showSettings && (
        <section className="st-section" style={{ marginTop: 6 }}>
          <div className="st-section-title">{t("drop.inlineSettings")}</div>
          <DropSettingsTab />
        </section>
      )}
    </PageShell>
  );
}

function HostPage() {
  const t = useT();
  return (
    <PageShell title={t("nav.host")} subtitle={t("nav.hostSub")}>
      <HostSettingsTab />
    </PageShell>
  );
}

function SettingsPage() {
  const t = useT();
  const update = useStore((s) => s.update);
  return (
    <PageShell title={t("nav.settings")} subtitle={t("nav.settingsSub")}>
      <div className="st-stack">
        {update?.enabled && api.updates && (
          <section className="st-section">
            <div className="st-section-title">{t("settings.tab.updates")}</div>
            <UpdateSettingsTab />
          </section>
        )}
        <GeneralSettingsTab onClose={() => store.setNavPage("remote")} />
      </div>
    </PageShell>
  );
}

function ProPage() {
  const t = useT();
  const web = api.kind === "web";
  return (
    <PageShell title={t("nav.pro")} subtitle={t("nav.proSub")}>
      <div className="st-stack">
        <div className="ws-pro-banner">
          <IconMonitor size={16} />
          <span>{t("nav.proBanner")}</span>
        </div>
        <section className="st-section">
          <div className="st-section-title">{t("settings.tab.server")}</div>
          <ServerSettingsTab />
        </section>
        {!web && (api.webdav || api.shareConfig) && <SyncSettingsTab />}
      </div>
    </PageShell>
  );
}
