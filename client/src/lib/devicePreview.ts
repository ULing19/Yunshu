// 设备列表在线状态与加密缩略图预载服务：
// - 仅对已配对（拥有固定 hostKey）的设备以 transferOnly=true 发起静默轻量 E2EE 探测（不唤醒休眠屏幕、不触发锁屏或防窥）；
// - 并发受限（最多 2 路）、45 秒新鲜度缓存、按账号隔离、离开设备页或切后台立即暂停，登出/切换账号自动清空。
import { useSyncExternalStore } from "react";
import { api, type FsResp, type SavedDevice, type SessionEvent } from "./api";
import { presetSettings } from "./presets";
import type { RemoteSession } from "./session";
import { store } from "./store";

export type PreviewStatus = "idle" | "probing" | "online" | "locked" | "offline";

export interface DevicePreviewEntry {
  status: PreviewStatus;
  /** `data:image/jpeg;base64,...` 加密拉取的低分辨率缩略图 */
  imageUrl: string | null;
  width: number;
  height: number;
  updatedAt: number;
}

const EMPTY_ENTRY: DevicePreviewEntry = Object.freeze({
  status: "idle",
  imageUrl: null,
  width: 0,
  height: 0,
  updatedAt: 0,
});

const PREVIEW_TTL_MS = 45_000;
const PROBE_CONNECT_TIMEOUT_MS = 5_000;
const SNAPSHOT_TIMEOUT_MS = 3_800;
const MAX_CONCURRENCY = 2;

let cacheScope = "";
let cache = new Map<string, DevicePreviewEntry>();
const inFlight = new Set<string>();
const pendingQueue: { key: string; device: SavedDevice; force: boolean }[] = [];
let activeWorkers = 0;
let queueActive = false;
let activeConsumers = 0;
let generation = 0;
const listeners = new Set<() => void>();
let hostOnlineUnsub: (() => void) | null = null;
let visibilityBound = false;
let knownDevicesForOnline = new Map<number, SavedDevice>();

function onVisibilityChange() {
  if (!document.hidden && queueActive) {
    pumpQueue();
  }
}

function emit() {
  for (const fn of listeners) fn();
}

function currentScope(): string {
  const acc = store.get().account;
  return acc?.enabled ? (acc.loggedIn ? `u:${acc.userId}` : "u:out") : "local";
}

function ensureScope() {
  const scope = currentScope();
  if (scope !== cacheScope) {
    cacheScope = scope;
    generation++;
    cache = new Map();
    inFlight.clear();
    pendingQueue.length = 0;
    emit();
  }
}

export function previewKeyOf(d: Pick<SavedDevice, "code" | "hostKey">): string {
  const k = d.hostKey?.trim().toLowerCase();
  return k ? `k:${k}` : `c:${d.code.trim()}`;
}

function findLiveSession(d: SavedDevice): RemoteSession | undefined {
  const key = d.hostKey?.trim().toLowerCase();
  return store
    .get()
    .sessions.find(
      (s) =>
        s.state === "live" &&
        s.sid !== null &&
        (s.code === d.code || s.directAddr === d.code || (!!key && s.hostKey?.trim().toLowerCase() === key)),
    );
}

function setEntry(key: string, patch: Partial<DevicePreviewEntry>) {
  const prev = cache.get(key) ?? EMPTY_ENTRY;
  const next: DevicePreviewEntry = {
    status: patch.status ?? prev.status,
    imageUrl: patch.imageUrl !== undefined ? patch.imageUrl : prev.imageUrl,
    width: patch.width !== undefined ? patch.width : prev.width,
    height: patch.height !== undefined ? patch.height : prev.height,
    updatedAt: patch.updatedAt !== undefined ? patch.updatedAt : prev.updatedAt,
  };
  cache.set(key, next);
  emit();
}

function requestSnapshotOverSid(
  sid: number,
  subscribeEvent: (cb: (ev: SessionEvent) => void) => () => void,
): Promise<Extract<FsResp, { kind: "snapshot" }> | null> {
  return new Promise((resolve) => {
    const reqId = Math.floor(Math.random() * 0x3fffffff) + 1;
    let settled = false;
    const done = (val: Extract<FsResp, { kind: "snapshot" }> | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      unsub();
      resolve(val);
    };
    const unsub = subscribeEvent((ev) => {
      if (ev.type === "fs" && ev.reqId === reqId) {
        done(ev.resp.kind === "snapshot" ? ev.resp : null);
      } else if (ev.type === "closed") {
        done(null);
      }
    });
    const timer = window.setTimeout(() => done(null), SNAPSHOT_TIMEOUT_MS);
    void api
      .command({
        cmd: "fs",
        sid,
        reqId,
        req: { op: "snapshot", maxWidth: 480, quality: 68 },
      })
      .catch(() => done(null));
  });
}

async function probeOne(device: SavedDevice, gen: number): Promise<void> {
  const key = previewKeyOf(device);
  const live = findLiveSession(device);
  if (live && live.sid !== null) {
    if (live.hostLocked) {
      setEntry(key, { status: "locked", imageUrl: null, width: 0, height: 0, updatedAt: Date.now() });
      return;
    }
    if (live.supportsPreview) {
      const snap = await requestSnapshotOverSid(live.sid, (cb) => live.addEventListener(cb));
      if (gen !== generation) return;
      if (snap?.locked) {
        setEntry(key, { status: "locked", imageUrl: null, width: 0, height: 0, updatedAt: Date.now() });
      } else if (snap && snap.data) {
        setEntry(key, {
          status: "online",
          imageUrl: `data:image/jpeg;base64,${snap.data}`,
          width: snap.width,
          height: snap.height,
          updatedAt: Date.now(),
        });
      } else {
        setEntry(key, { status: "online", updatedAt: Date.now() });
      }
      return;
    }
    setEntry(key, { status: "online", updatedAt: Date.now() });
    return;
  }

  // 绝不对未配对（无固定 hostKey）的设备发起静默探测，避免触发多余配对码请求
  if (!device.hostKey?.trim()) {
    return;
  }

  const prev = cache.get(key);
  if (!prev || prev.status === "idle") {
    setEntry(key, { status: "probing" });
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

  const eventListeners = new Set<(ev: SessionEvent) => void>();
  let helloSupportsPreview: boolean | null = null;
  let helloResolve: ((ok: boolean) => void) | null = null;
  const helloPromise = new Promise<boolean>((resolve) => {
    helloResolve = resolve;
  });

  const onEvent = (ev: SessionEvent) => {
    if (ev.type === "hello") {
      helloSupportsPreview = ev.supportsPreview === true;
      helloResolve?.(true);
    } else if (ev.type === "closed") {
      helloResolve?.(false);
    }
    for (const cb of eventListeners) cb(ev);
  };

  let sid: number | null = null;
  let timedOut = false;
  try {
    const opts = {
      resume: device.resume,
      hostKey: device.hostKey,
      pairing: null,
      settings: presetSettings("balanced", "h264"),
      audio: false,
      transferOnly: true,
    };
    const connectPromise = device.code.includes(":")
      ? api.connectDirect(device.code, opts, view, onEvent, false)
      : api.connect(device.code, opts, view, onEvent, false);
    // 若超时后底层才完成握手，立即主动关闭避免残留静默会话
    void connectPromise.then(
      (late) => {
        if (timedOut) {
          void api.command({ cmd: "disconnect", sid: late.sid }).catch(() => {});
        }
      },
      () => {},
    );
    const info = await Promise.race([
      connectPromise,
      new Promise<null>((resolve) =>
        window.setTimeout(() => {
          timedOut = true;
          resolve(null);
        }, PROBE_CONNECT_TIMEOUT_MS),
      ),
    ]);
    if (!info) {
      if (gen === generation) {
        setEntry(key, { status: "offline", updatedAt: Date.now() });
      }
      return;
    }
    sid = info.sid;
    if (gen !== generation || !store.get().devicePreview) {
      return;
    }

    if (helloSupportsPreview === null) {
      await Promise.race([
        helloPromise,
        new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 1_500)),
      ]);
    }
    if (gen !== generation) return;

    if (helloSupportsPreview) {
      const snap = await requestSnapshotOverSid(sid, (cb) => {
        eventListeners.add(cb);
        return () => void eventListeners.delete(cb);
      });
      if (gen !== generation) return;
      if (snap?.locked) {
        setEntry(key, { status: "locked", imageUrl: null, width: 0, height: 0, updatedAt: Date.now() });
      } else if (snap && snap.data) {
        setEntry(key, {
          status: "online",
          imageUrl: `data:image/jpeg;base64,${snap.data}`,
          width: snap.width,
          height: snap.height,
          updatedAt: Date.now(),
        });
      } else {
        setEntry(key, { status: "online", updatedAt: Date.now() });
      }
    } else {
      setEntry(key, { status: "online", updatedAt: Date.now() });
    }
  } catch {
    if (gen === generation) {
      setEntry(key, { status: "offline", updatedAt: Date.now() });
    }
  } finally {
    if (sid !== null) {
      void api.command({ cmd: "disconnect", sid }).catch(() => {});
    }
    view.dispose();
  }
}

function pumpQueue() {
  ensureScope();
  if (!queueActive || !store.get().devicePreview || document.hidden) return;
  const gen = generation;
  while (activeWorkers < MAX_CONCURRENCY && pendingQueue.length > 0) {
    const next = pendingQueue.shift()!;
    if (inFlight.has(next.key)) continue;
    const existing = cache.get(next.key);
    if (!next.force && existing && existing.updatedAt > 0 && Date.now() - existing.updatedAt < PREVIEW_TTL_MS) {
      continue;
    }
    inFlight.add(next.key);
    activeWorkers++;
    emit();
    void probeOne(next.device, gen).finally(() => {
      inFlight.delete(next.key);
      activeWorkers = Math.max(0, activeWorkers - 1);
      emit();
      pumpQueue();
    });
  }
}

export function setPreviewQueueActive(active: boolean) {
  queueActive = active;
  if (active) {
    if (!visibilityBound && typeof document !== "undefined") {
      visibilityBound = true;
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (!hostOnlineUnsub) {
      hostOnlineUnsub = api.onHostOnline((numCode) => {
        if (!queueActive || !store.get().devicePreview) return;
        const dev = knownDevicesForOnline.get(numCode);
        if (dev) enqueueDevicePreview(dev, true);
      });
    }
    pumpQueue();
  } else {
    pendingQueue.length = 0;
    hostOnlineUnsub?.();
    hostOnlineUnsub = null;
    if (visibilityBound && typeof document !== "undefined") {
      visibilityBound = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
  }
}

/** 引用计数激活预览队列，防止页面切换过渡期卸载与挂载互相覆盖 */
export function acquirePreviewQueue(): () => void {
  activeConsumers++;
  if (activeConsumers === 1) {
    setPreviewQueueActive(true);
  } else {
    pumpQueue();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeConsumers = Math.max(0, activeConsumers - 1);
    if (activeConsumers === 0) {
      setPreviewQueueActive(false);
    }
  };
}

export function enqueueDevicePreview(device: SavedDevice, force = false) {
  ensureScope();
  if (!store.get().devicePreview) return;
  if (!device.hostKey?.trim() && !findLiveSession(device)) return;
  const key = previewKeyOf(device);
  const existing = cache.get(key);
  if (!force && existing && existing.updatedAt > 0 && Date.now() - existing.updatedAt < PREVIEW_TTL_MS) {
    return;
  }
  if (inFlight.has(key) || pendingQueue.some((item) => item.key === key)) return;
  pendingQueue.push({ key, device, force });
  pumpQueue();
}

export function scheduleDevicePreviews(devices: SavedDevice[], force = false) {
  ensureScope();
  knownDevicesForOnline = new Map();
  for (const d of devices) {
    const num = Number(d.code.replace(/\D/g, ""));
    if (/^\d{6}$/.test(d.code) && Number.isFinite(num)) {
      knownDevicesForOnline.set(num, d);
    }
  }
  if (!store.get().devicePreview) return;
  for (const d of devices) {
    enqueueDevicePreview(d, force);
  }
}

export function clearDevicePreviews() {
  generation++;
  cache = new Map();
  inFlight.clear();
  pendingQueue.length = 0;
  emit();
}

export function useDevicePreview(device: Pick<SavedDevice, "code" | "hostKey">): DevicePreviewEntry {
  const key = previewKeyOf(device);
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => {
      ensureScope();
      return cache.get(key) ?? EMPTY_ENTRY;
    },
  );
}

export function usePreviewBusy(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => activeWorkers > 0 || pendingQueue.length > 0,
  );
}
