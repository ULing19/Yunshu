// UU 风格彩色分层图标：文件/磁盘类型、空状态纸箱、侧栏设备与导航徽章图标
import type { SVGProps } from "react";

type SvgP = SVGProps<SVGSVGElement> & { size?: number };

export type FileIconKind =
  | "drive"
  | "folder"
  | "folder-docs"
  | "folder-desktop"
  | "folder-pictures"
  | "folder-downloads"
  | "folder-music"
  | "folder-videos"
  | "image"
  | "video"
  | "audio"
  | "archive"
  | "pdf"
  | "code"
  | "text"
  | "doc"
  | "sheet"
  | "slide"
  | "app"
  | "file";

const IMG_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic", "heif", "ico", "raw", "tif", "tiff"]);
const VID_EXT = new Set(["mp4", "mkv", "mov", "avi", "wmv", "webm", "flv", "m4v", "ts", "mts"]);
const AUD_EXT = new Set(["mp3", "wav", "flac", "aac", "ogg", "m4a", "wma", "opus", "mid"]);
const ARC_EXT = new Set(["zip", "rar", "7z", "tar", "gz", "bz2", "xz", "tgz", "zst", "iso"]);
const CODE_EXT = new Set([
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rs", "go", "java", "kt", "kts", "swift",
  "c", "h", "cpp", "hpp", "cs", "php", "rb", "sh", "ps1", "bat", "cmd", "sql", "html", "css",
  "scss", "less", "json", "yaml", "yml", "toml", "xml", "gradle", "cmake", "vue", "svelte",
]);
const DOC_EXT = new Set(["doc", "docx", "rtf", "odt"]);
const SHEET_EXT = new Set(["xls", "xlsx", "csv", "ods", "tsv"]);
const SLIDE_EXT = new Set(["ppt", "pptx", "odp", "key"]);
const TXT_EXT = new Set(["txt", "md", "log", "ini", "conf", "cfg", "env", "license", "readme"]);
const APP_EXT = new Set(["exe", "msi", "apk", "dmg", "pkg", "deb", "rpm", "appimage", "ipa"]);

export function inferFileIconKind(name: string, isDir: boolean, isRoot = false): FileIconKind {
  if (isRoot) return "drive";
  if (isDir) {
    const low = name.trim().toLowerCase();
    if (low === "desktop" || low === "桌面") return "folder-desktop";
    if (low === "documents" || low === "my documents" || low === "文档" || low === "我的文档") return "folder-docs";
    if (low === "pictures" || low === "photos" || low === "dcim" || low === "图片" || low === "相册") return "folder-pictures";
    if (low === "downloads" || low === "下载") return "folder-downloads";
    if (low === "music" || low === "音乐") return "folder-music";
    if (low === "videos" || low === "movies" || low === "视频" || low === "影片") return "folder-videos";
    return "folder";
  }
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 && dot < name.length - 1 ? name.slice(dot + 1).toLowerCase() : "";
  if (ext === "pdf") return "pdf";
  if (IMG_EXT.has(ext)) return "image";
  if (VID_EXT.has(ext)) return "video";
  if (AUD_EXT.has(ext)) return "audio";
  if (ARC_EXT.has(ext)) return "archive";
  if (DOC_EXT.has(ext)) return "doc";
  if (SHEET_EXT.has(ext)) return "sheet";
  if (SLIDE_EXT.has(ext)) return "slide";
  if (CODE_EXT.has(ext)) return "code";
  if (TXT_EXT.has(ext)) return "text";
  if (APP_EXT.has(ext)) return "app";
  return "file";
}

function DocShell({
  accent,
  fold,
  size = 18,
  rest,
  children,
}: {
  accent: string;
  fold: string;
  size?: number;
  rest: SVGProps<SVGSVGElement>;
  children: React.ReactNode;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden {...rest}>
      <path d="M5 3.5A1.5 1.5 0 0 1 6.5 2h7.6L19 6.9v13.6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20.5v-17Z" fill={accent} />
      <path d="M14.1 2v3.9a1 1 0 0 0 1 1H19L14.1 2Z" fill={fold} />
      {children}
    </svg>
  );
}

export function FileTypeIcon({ kind, size = 18, ...rest }: SvgP & { kind: FileIconKind }) {
  if (kind === "drive") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden {...rest}>
        <path d="M4.6 7.4A2.4 2.4 0 0 1 7 5h10a2.4 2.4 0 0 1 2.4 2.4L21 15v2.2A2.3 2.3 0 0 1 18.7 19.5H5.3A2.3 2.3 0 0 1 3 17.2V15l1.6-7.6Z" fill="#DCE3EC" />
        <rect x="3" y="13.5" width="18" height="6" rx="2" fill="#8C97A8" />
        <rect x="4.5" y="14.7" width="15" height="3.6" rx="1.1" fill="#697486" />
        <circle cx="17.2" cy="16.5" r="1" fill="#35D07F" />
        <rect x="5.8" y="16" width="5.5" height="1" rx="0.5" fill="#B8C2D1" />
        <path d="M6.2 7.2h11.6l1.1 5.3H5.1l1.1-5.3Z" fill="#EEF2F6" />
      </svg>
    );
  }
  if (kind.startsWith("folder")) {
    const palette: Record<string, [string, string, string]> = {
      folder: ["#F3B749", "#FFCF6E", "#C9891F"],
      "folder-docs": ["#5D9BF8", "#80B2FC", "#2D6CD1"],
      "folder-desktop": ["#2FA7DF", "#58C2F0", "#1776AC"],
      "folder-pictures": ["#3BB28B", "#62CCA8", "#1F8262"],
      "folder-downloads": ["#4F8CE8", "#74A8F5", "#2B62B8"],
      "folder-music": ["#9370DB", "#B092EB", "#6544AE"],
      "folder-videos": ["#E56B6F", "#F28B8E", "#B64145"],
    };
    const [back, front, glyph] = palette[kind] ?? palette.folder;
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden {...rest}>
        <path d="M2.5 6.8A2.3 2.3 0 0 1 4.8 4.5h4.1l2 2.2h8.3a2.3 2.3 0 0 1 2.3 2.3v8.4a2.3 2.3 0 0 1-2.3 2.3H4.8a2.3 2.3 0 0 1-2.3-2.3V6.8Z" fill={back} />
        <rect x="2.5" y="8.4" width="19" height="11.3" rx="2.1" fill={front} />
        {kind === "folder-docs" && (
          <path d="M8.5 12h7M8.5 14.5h7M8.5 17h4.5" stroke={glyph} strokeWidth="1.4" strokeLinecap="round" opacity="0.65" />
        )}
        {kind === "folder-desktop" && (
          <rect x="8.2" y="11.6" width="7.6" height="5" rx="1" stroke="#FFFFFF" strokeWidth="1.3" fill="none" opacity="0.9" />
        )}
        {kind === "folder-pictures" && (
          <path d="M8.4 16.4l2.4-2.8 1.9 2 1.5-1.5 1.9 2.3H8.4Z" fill="#FFFFFF" opacity="0.88" />
        )}
        {kind === "folder-downloads" && (
          <path d="M12 11.4v4.4M10 14l2 2 2-2" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {kind === "folder-music" && (
          <path d="M10.5 16.2v-4l4-.8v3.8" stroke="#FFFFFF" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        )}
        {kind === "folder-videos" && (
          <path d="M10.6 11.8l4.2 2.4-4.2 2.4v-4.8Z" fill="#FFFFFF" opacity="0.9" />
        )}
      </svg>
    );
  }
  switch (kind) {
    case "pdf":
      return (
        <DocShell accent="#E84D4F" fold="#F6A2A3" size={size} rest={rest}>
          <rect x="7" y="11.2" width="10" height="5.6" rx="1" fill="white" fillOpacity="0.94" />
          <path d="M8.6 15.2v-2.4h1c.6 0 .9.3.9.8s-.3.8-.9.8h-.9M11.6 15.2v-2.4h.9c.7 0 1.2.5 1.2 1.2s-.5 1.2-1.2 1.2h-.9M14.7 15.2v-2.4h1.3M14.7 14h1" stroke="#D13638" strokeWidth="0.9" strokeLinecap="round" strokeLinejoin="round" />
        </DocShell>
      );
    case "doc":
      return (
        <DocShell accent="#3A7BD5" fold="#9CC0F2" size={size} rest={rest}>
          <path d="M8.2 11.4h7.6M8.2 14.2h7.6M8.2 17h4.8" stroke="white" strokeWidth="1.5" strokeLinecap="round" />
        </DocShell>
      );
    case "sheet":
      return (
        <DocShell accent="#2E9E6B" fold="#8AD9B3" size={size} rest={rest}>
          <rect x="7.8" y="10.8" width="8.4" height="6.8" rx="0.9" stroke="white" strokeWidth="1.2" />
          <path d="M7.8 13.4h8.4M11.6 10.8v6.8" stroke="white" strokeWidth="1.1" />
        </DocShell>
      );
    case "slide":
      return (
        <DocShell accent="#E67E35" fold="#F5BE95" size={size} rest={rest}>
          <rect x="7.8" y="11" width="8.4" height="5.6" rx="0.8" fill="white" fillOpacity="0.92" />
          <path d="M12 16.6v1.6M10 18.2h4" stroke="white" strokeWidth="1.2" strokeLinecap="round" />
        </DocShell>
      );
    case "image":
      return (
        <DocShell accent="#1DA69A" fold="#85DCD4" size={size} rest={rest}>
          <circle cx="9.6" cy="11.2" r="1.3" fill="white" />
          <path d="M7.6 17.2l3.1-3.4 2.1 2.1 1.7-1.7 2 3H7.6Z" fill="white" fillOpacity="0.92" />
        </DocShell>
      );
    case "video":
      return (
        <DocShell accent="#7B61D9" fold="#C3B4F5" size={size} rest={rest}>
          <circle cx="12" cy="14" r="4.2" fill="white" fillOpacity="0.22" />
          <path d="M10.8 11.9l3.7 2.1-3.7 2.1v-4.2Z" fill="white" />
        </DocShell>
      );
    case "audio":
      return (
        <DocShell accent="#D65C9B" fold="#F0B1D2" size={size} rest={rest}>
          <path d="M10.8 16.5v-5.2l4.4-1v5" stroke="white" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="9.6" cy="16.5" r="1.3" fill="white" />
          <circle cx="14" cy="15.4" r="1.3" fill="white" />
        </DocShell>
      );
    case "archive":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden {...rest}>
          <rect x="4" y="4" width="16" height="16" rx="2.8" fill="#D99430" />
          <rect x="10.4" y="4" width="3.2" height="16" fill="#F6D59A" />
          <path d="M10.4 6.5h1.6M12 8.7h1.6M10.4 10.9h1.6M12 13.1h1.6" stroke="#A66A14" strokeWidth="1.2" strokeLinecap="round" />
          <rect x="9.6" y="14.4" width="4.8" height="3.2" rx="0.9" fill="#8E5910" />
        </svg>
      );
    case "code":
      return (
        <DocShell accent="#4B5F7A" fold="#A8B8CE" size={size} rest={rest}>
          <path d="M10.2 12l-2 2.2 2 2.2M13.8 12l2 2.2-2 2.2M12.6 11.4l-1.2 5.6" stroke="white" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </DocShell>
      );
    case "app":
      return (
        <DocShell accent="#2C82C9" fold="#8EC3EE" size={size} rest={rest}>
          <rect x="8.3" y="11" width="3.1" height="3.1" rx="0.6" fill="white" />
          <rect x="12.6" y="11" width="3.1" height="3.1" rx="0.6" fill="white" fillOpacity="0.8" />
          <rect x="8.3" y="15.3" width="3.1" height="3.1" rx="0.6" fill="white" fillOpacity="0.8" />
          <rect x="12.6" y="15.3" width="3.1" height="3.1" rx="0.6" fill="white" />
        </DocShell>
      );
    case "text":
      return (
        <DocShell accent="#6E8299" fold="#BCC9D8" size={size} rest={rest}>
          <path d="M8.3 11.4h7.4M8.3 14h7.4M8.3 16.6h5" stroke="white" strokeWidth="1.35" strokeLinecap="round" />
        </DocShell>
      );
    default:
      return (
        <DocShell accent="#93A3B8" fold="#CFD8E3" size={size} rest={rest}>
          <path d="M8.5 13h7M8.5 15.8h4.5" stroke="white" strokeWidth="1.35" strokeLinecap="round" />
        </DocShell>
      );
  }
}

/** 扁平蓝灰色空纸箱插画（参考 UU 远程空映射/空传输列表） */
export function IconEmptyBox({ size = 84, ...rest }: SvgP) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" fill="none" aria-hidden {...rest}>
      <ellipse cx="48" cy="79" rx="26" ry="5.5" fill="currentColor" fillOpacity="0.06" />
      <path d="M26 42l22-10 22 10v24L48 76 26 66V42Z" fill="#9FC5EC" />
      <path d="M26 42l22 10v24L26 66V42Z" fill="#B5D4F3" />
      <path d="M70 42L48 52v24l22-10V42Z" fill="#8BB7E6" />
      <path d="M26 42l22-10 22 10-22 10-22-10Z" fill="#6F9FD6" />
      {/* 打开的纸箱盖子 */}
      <path d="M26 42l-9-8 22-9 9 7-22 10Z" fill="#C9E0F7" />
      <path d="M70 42l9-8-22-9-9 7 22 10Z" fill="#DCEBFB" />
      <path d="M26 42l-7 10 22 10 7-10-22-10Z" fill="#D5E7F9" fillOpacity="0.92" />
      <path d="M70 42l7 10-22 10-7-10 22-10Z" fill="#B8D5F2" fillOpacity="0.92" />
      {/* 漂浮星芒点 */}
      <circle cx="46" cy="27" r="2.2" fill="#8EBBE8" />
      <circle cx="57" cy="23" r="1.4" fill="#B8D5F2" />
    </svg>
  );
}

export type SidebarDeviceOs = "win" | "mac" | "linux" | "tablet" | "phone";

/** 侧栏设备具体图标：圆角彩色/灰色方块 + 白色平台剪影 */
export function SidebarDeviceIcon({
  os,
  online,
  locked = false,
  size = 20,
}: {
  os: SidebarDeviceOs;
  online: boolean;
  locked?: boolean;
  size?: number;
}) {
  const bg = online ? (locked ? "#D9822B" : "#1B82F2") : "#B9C1CC";
  return (
    <span
      className={`uu-dev-icon ${online ? (locked ? "is-locked" : "is-online") : "is-offline"}`}
      style={{ width: size, height: size, background: online ? bg : undefined }}
      aria-hidden
    >
      <svg width={Math.round(size * 0.68)} height={Math.round(size * 0.68)} viewBox="0 0 16 16" fill="none">
        {os === "phone" && (
          <>
            <rect x="4.5" y="1.8" width="7" height="12.4" rx="1.6" stroke="#FFFFFF" strokeWidth="1.4" />
            <path d="M7 11.8h2" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" />
          </>
        )}
        {os === "tablet" && (
          <>
            <rect x="2.4" y="3.2" width="11.2" height="9.6" rx="1.6" stroke="#FFFFFF" strokeWidth="1.4" />
            <path d="M6.8 10.6h2.4" stroke="#FFFFFF" strokeWidth="1.2" strokeLinecap="round" />
          </>
        )}
        {os === "mac" && (
          <>
            <rect x="2.4" y="3" width="11.2" height="7.8" rx="1.4" stroke="#FFFFFF" strokeWidth="1.35" />
            <path d="M1.4 12.2h13.2" stroke="#FFFFFF" strokeWidth="1.4" strokeLinecap="round" />
          </>
        )}
        {os === "linux" && (
          <>
            <rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.5" stroke="#FFFFFF" strokeWidth="1.35" />
            <path d="M5 6.4l2 1.6-2 1.6M8.2 9.6H11" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
        {os === "win" && (
          <>
            <rect x="2.3" y="2.3" width="4.8" height="4.8" rx="0.9" fill="#FFFFFF" />
            <rect x="8.9" y="2.3" width="4.8" height="4.8" rx="0.9" fill="#FFFFFF" />
            <rect x="2.3" y="8.9" width="4.8" height="4.8" rx="0.9" fill="#FFFFFF" />
            <rect x="8.9" y="8.9" width="4.8" height="4.8" rx="0.9" fill="#FFFFFF" />
          </>
        )}
      </svg>
    </span>
  );
}

/** 侧栏功能子项图标徽章（贴近 UU 的圆角蓝底白图） */
export function SidebarNavBadgeIcon({
  kind,
  size = 18,
}: {
  kind: "allDevices" | "assist" | "favorite";
  size?: number;
}) {
  const bg = kind === "favorite" ? "#E89A2C" : "#1B82F2";
  return (
    <span className="uu-nav-badge-icon" style={{ width: size, height: size, background: bg }} aria-hidden>
      <svg width={Math.round(size * 0.66)} height={Math.round(size * 0.66)} viewBox="0 0 16 16" fill="none">
        {kind === "allDevices" && (
          <>
            <circle cx="5" cy="5" r="2.1" fill="#FFFFFF" />
            <circle cx="11" cy="5" r="2.1" fill="#FFFFFF" />
            <circle cx="5" cy="11" r="2.1" fill="#FFFFFF" />
            <circle cx="11" cy="11" r="2.1" fill="#FFFFFF" />
          </>
        )}
        {kind === "assist" && (
          <path d="M9.2 1.8L3.4 9h4.1l-0.7 5.2L12.6 7H8.5l0.7-5.2Z" fill="#FFFFFF" />
        )}
        {kind === "favorite" && (
          <path d="M8 2.2l1.8 3.6 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4L2.2 6.4l4-.6L8 2.2Z" fill="#FFFFFF" />
        )}
      </svg>
    </span>
  );
}
