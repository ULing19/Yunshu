import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface ScanDropRtcSnapshot {
  roomId: string;
  wsConnected: boolean;
  selfClientId?: string | null;
  peerIds: string[];
}

interface RtcSignalMessage {
  type: string;
  from?: string;
  sid?: string;
  silent?: boolean;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit | null;
}

const RTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.hitv.com:3478" },
  { urls: "stun:stun.miwifi.com:3478" },
  { urls: "stun:stun.douyucdn.cn:18000" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

const P2P_FRAME_TEXT = 1;
const P2P_FRAME_BINARY = 2;
const P2P_CONNECT_TIMEOUT_MS = 10_000;
const DC_BUFFERED_HIGH_WATER = 1024 * 1024;
const DC_BUFFERED_LOW_WATER = 256 * 1024;

function randomSid(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function isPrivateOrLocalIp(addr: string): boolean {
  const ip = addr.trim().toLowerCase();
  if (!ip) return false;
  if (ip.endsWith(".local")) return true;
  if (
    ip.startsWith("10.") ||
    ip.startsWith("192.168.") ||
    ip.startsWith("169.254.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  ) {
    return true;
  }
  return ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd") || ip === "::1";
}

function isTailscaleIp(addr: string): boolean {
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(addr.trim());
}

function isGlobalIpv6(addr: string): boolean {
  const ip = addr.trim().toLowerCase();
  return ip.includes(":") && /^[23][0-9a-f]{0,3}:/.test(ip);
}

/**
 * 借用 Tauri WebView2 (Chromium) 原生 WebRTC DataChannel 与 ScanDrop 网页端建立局域网/跨网 P2P 直连。
 * WS 信令仍由 Rust 端维护，二进制分块经 Tauri v2 原始字节 IPC 零 JSON 序列化直通 Rust。
 */
export class ScanDropRtcBridge {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private sid = "";
  private roomId = "";
  private selfClientId = "";
  private peerId = "";
  private status: "idle" | "probing" | "open" | "relay" = "idle";
  private remoteDescSet = false;
  private pendingRemoteIce: (RTCIceCandidateInit | null)[] = [];
  private connectTimer: number | null = null;
  private statsTimer: number | null = null;
  private rxChain: Promise<void> = Promise.resolve();
  private outQueue: (string | ArrayBuffer)[] = [];
  private unlistenSignal: UnlistenFn | null = null;
  private started = false;
  private latestSnap: ScanDropRtcSnapshot | null = null;
  private disposed = false;
  private lastNotifiedKey = "";
  private readonly textDecoder = new TextDecoder();

  async start(): Promise<void> {
    const outChannel = new Channel<ArrayBuffer>();
    outChannel.onmessage = (buf) => {
      this.handleRustOutbound(buf);
    };
    await invoke("scandrop_p2p_attach", { onOut: outChannel });

    if (this.disposed) return;
    this.unlistenSignal = await listen<RtcSignalMessage>("scandrop://rtc-signal", (ev) => {
      void this.handleSignal(ev.payload);
    });
    if (this.disposed) {
      this.unlistenSignal();
      this.unlistenSignal = null;
      return;
    }
    this.started = true;
    if (this.latestSnap) {
      this.reconcile(this.latestSnap);
    }
  }

  reconcile(snap: ScanDropRtcSnapshot): void {
    if (this.disposed) return;
    this.latestSnap = snap;
    if (!this.started) return;
    const nextRoom = snap.roomId || "";
    const nextSelf = snap.selfClientId || "";
    const peers = snap.peerIds || [];

    if (this.roomId !== nextRoom) {
      this.teardown("idle", false);
      this.roomId = nextRoom;
    }
    this.selfClientId = nextSelf;

    if (!snap.wsConnected || !nextSelf || peers.length !== 1) {
      if (this.status !== "idle" || this.pc || this.dc || this.peerId) {
        this.teardown("idle", peers.length > 1);
      }
      return;
    }

    const remoteId = peers[0];
    if (
      this.peerId === remoteId &&
      (this.status === "probing" || this.status === "open" || this.status === "relay")
    ) {
      return;
    }

    this.teardown("probing", Boolean(this.peerId && this.peerId !== remoteId));
    this.peerId = remoteId;
    this.status = "probing";

    // 与 scan-drop/public/app.js 保持一致：字典序更小的 clientId 作为 Offer 发起方
    if (nextSelf < remoteId) {
      void this.startOffer(remoteId, false);
    } else {
      const waitSid = randomSid();
      this.sid = waitSid;
      this.scheduleTimeout(waitSid);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.teardown("idle", true);
    if (this.unlistenSignal) {
      this.unlistenSignal();
      this.unlistenSignal = null;
    }
  }

  private sendSignal(payload: Record<string, unknown>): void {
    void invoke("scandrop_rtc_signal", { raw: JSON.stringify(payload) }).catch(() => {
      // WS 未连接或房间已销毁时静默忽略
    });
  }

  private notifyState(connected: boolean, peerId: string | null, route: string | null): void {
    if (!this.roomId) return;
    const key = `${this.roomId}|${connected ? 1 : 0}|${peerId ?? ""}|${route ?? ""}`;
    if (key === this.lastNotifiedKey) return;
    this.lastNotifiedKey = key;
    void invoke("scandrop_p2p_state", { roomId: this.roomId, connected, peerId, route }).catch(() => {
      // 窗口关闭时静默忽略
    });
  }

  private clearTimers(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.statsTimer !== null) {
      window.clearTimeout(this.statsTimer);
      this.statsTimer = null;
    }
  }

  private scheduleTimeout(sid: string): void {
    this.clearTimers();
    this.connectTimer = window.setTimeout(() => {
      if (this.sid === sid && this.status !== "open") {
        this.teardown("relay", true, true);
      }
    }, P2P_CONNECT_TIMEOUT_MS);
  }

  private teardown(
    nextStatus: "idle" | "probing" | "relay",
    notifyPeer: boolean,
    preservePeerId = false
  ): void {
    const prevPeer = this.peerId;
    const prevSid = this.sid;
    const wasOpen = this.status === "open";

    this.clearTimers();
    this.sid = "";
    this.remoteDescSet = false;
    this.pendingRemoteIce = [];
    this.outQueue = [];
    this.status = nextStatus;
    if (!preservePeerId) {
      this.peerId = "";
    }

    if (this.dc) {
      this.dc.onopen = null;
      this.dc.onmessage = null;
      this.dc.onclose = null;
      this.dc.onerror = null;
      this.dc.onbufferedamountlow = null;
      try {
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }

    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.ondatachannel = null;
      this.pc.onconnectionstatechange = null;
      this.pc.oniceconnectionstatechange = null;
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }

    if (notifyPeer && prevPeer && prevSid) {
      this.sendSignal({ type: "rtc-bye", to: prevPeer, sid: prevSid });
    }
    if (wasOpen) {
      this.notifyState(false, null, null);
    }
  }

  private createPeerConnection(remoteId: string, sid: string): RTCPeerConnection {
    const pc = new RTCPeerConnection({
      iceServers: RTC_ICE_SERVERS,
      iceCandidatePoolSize: 4,
      bundlePolicy: "max-bundle",
    });

    this.pc = pc;
    this.sid = sid;
    this.peerId = remoteId;
    this.remoteDescSet = false;
    this.pendingRemoteIce = [];

    pc.onicecandidate = (ev) => {
      if (this.sid !== sid || this.pc !== pc) return;
      this.sendSignal({
        type: "rtc-ice",
        to: remoteId,
        sid,
        candidate: ev.candidate ? ev.candidate.toJSON() : null,
      });
    };

    const onStateChange = () => {
      if (this.sid !== sid || this.pc !== pc) return;
      const st = pc.connectionState || pc.iceConnectionState;
      if (st === "failed" || st === "closed") {
        this.teardown("relay", false, true);
      }
    };
    pc.onconnectionstatechange = onStateChange;
    pc.oniceconnectionstatechange = onStateChange;
    return pc;
  }

  private attachDataChannel(dc: RTCDataChannel, sid: string): void {
    if (this.sid !== sid) {
      try {
        dc.close();
      } catch {
        // ignore
      }
      return;
    }

    dc.binaryType = "arraybuffer";
    dc.bufferedAmountLowThreshold = DC_BUFFERED_LOW_WATER;
    this.dc = dc;

    dc.onopen = () => {
      if (this.sid !== sid || this.dc !== dc) return;
      this.clearTimers();
      this.status = "open";
      this.notifyState(true, this.peerId, "wan");
      this.flushOutQueue();
      void this.detectRoute(this.pc, sid);
      this.statsTimer = window.setTimeout(() => {
        void this.detectRoute(this.pc, sid);
      }, 900);
    };

    dc.onbufferedamountlow = () => {
      if (this.sid !== sid || this.dc !== dc) return;
      this.flushOutQueue();
    };

    dc.onmessage = (ev) => {
      if (this.sid !== sid) return;
      const payload = ev.data;
      // 串行化入站 IPC，保证 file-start -> chunks -> file-end 严格保序
      this.rxChain = this.rxChain.then(async () => {
        if (this.disposed || this.sid !== sid) return;
        try {
          if (typeof payload === "string") {
            await invoke("scandrop_p2p_text", { raw: payload });
          } else if (payload instanceof ArrayBuffer) {
            await invoke("scandrop_p2p_binary", payload);
          } else if (payload instanceof Blob) {
            const buf = await payload.arrayBuffer();
            await invoke("scandrop_p2p_binary", buf);
          }
        } catch {
          // ignore transient IPC error on close
        }
      });
    };

    dc.onclose = () => {
      if (this.sid !== sid) return;
      this.teardown("relay", false, true);
    };

    dc.onerror = () => {
      if (this.sid !== sid) return;
      this.teardown("relay", false, true);
    };
  }

  private async detectRoute(pc: RTCPeerConnection | null, sid: string): Promise<void> {
    if (!pc || this.sid !== sid || this.status !== "open") return;
    try {
      const stats = await pc.getStats();
      if (this.sid !== sid || this.status !== "open") return;

      let selectedPair: Record<string, unknown> | null = null;
      const locals = new Map<string, Record<string, unknown>>();
      const remotes = new Map<string, Record<string, unknown>>();

      stats.forEach((report) => {
        const rec = report as unknown as Record<string, unknown>;
        if (rec.type === "local-candidate") locals.set(String(rec.id), rec);
        else if (rec.type === "remote-candidate") remotes.set(String(rec.id), rec);
        else if (
          rec.type === "candidate-pair" &&
          rec.state === "succeeded" &&
          (rec.selected || rec.nominated)
        ) {
          selectedPair = rec;
        }
      });

      if (!selectedPair) return;
      const local = locals.get(String((selectedPair as Record<string, unknown>).localCandidateId));
      const remote = remotes.get(String((selectedPair as Record<string, unknown>).remoteCandidateId));
      const localAddr = String(local?.address || local?.ip || "");
      const remoteAddr = String(remote?.address || remote?.ip || "");

      let route = "wan";
      if (isTailscaleIp(localAddr) || isTailscaleIp(remoteAddr)) {
        route = "ts";
      } else if (
        (local?.candidateType === "host" && remote?.candidateType === "host") ||
        (isPrivateOrLocalIp(localAddr) && isPrivateOrLocalIp(remoteAddr))
      ) {
        route = "lan";
      } else if (isGlobalIpv6(localAddr) && isGlobalIpv6(remoteAddr)) {
        route = "ipv6";
      }
      this.notifyState(true, this.peerId, route);
    } catch {
      // ignore stats failures
    }
  }

  private handleRustOutbound(buf: ArrayBuffer): void {
    if (!this.dc || this.dc.readyState !== "open") return;
    const bytes = new Uint8Array(buf);
    if (bytes.length < 2) return;
    const kind = bytes[0];
    if (kind === P2P_FRAME_TEXT) {
      const text = this.textDecoder.decode(bytes.subarray(1));
      this.outQueue.push(text);
    } else if (kind === P2P_FRAME_BINARY) {
      this.outQueue.push(buf.slice(1));
    }
    this.flushOutQueue();
  }

  private flushOutQueue(): void {
    const dc = this.dc;
    if (!dc || dc.readyState !== "open") {
      this.outQueue = [];
      return;
    }
    while (this.outQueue.length > 0 && dc.bufferedAmount <= DC_BUFFERED_HIGH_WATER) {
      const item = this.outQueue.shift()!;
      try {
        if (typeof item === "string") {
          dc.send(item);
        } else {
          dc.send(item);
        }
      } catch {
        this.teardown("relay", false, true);
        return;
      }
    }
  }

  private async addRemoteIce(pc: RTCPeerConnection, candidate: RTCIceCandidateInit | null): Promise<void> {
    try {
      if (candidate === null) {
        await pc.addIceCandidate(null);
      } else {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
    } catch {
      // Ignore stale or browser-rejected ICE candidate
    }
  }

  private async drainPendingIce(sid: string): Promise<void> {
    if (!this.pc || this.sid !== sid || !this.remoteDescSet) return;
    const list = this.pendingRemoteIce.splice(0, this.pendingRemoteIce.length);
    for (const c of list) {
      await this.addRemoteIce(this.pc, c);
    }
  }

  private async startOffer(remoteId: string, silent: boolean): Promise<void> {
    const sid = randomSid();
    try {
      const pc = this.createPeerConnection(remoteId, sid);
      const dc = pc.createDataChannel("scandrop", { ordered: true });
      this.attachDataChannel(dc, sid);
      this.scheduleTimeout(sid);

      const offer = await pc.createOffer();
      if (this.sid !== sid) return;
      await pc.setLocalDescription(offer);
      this.sendSignal({
        type: "rtc-offer",
        to: remoteId,
        sid,
        silent,
        sdp: pc.localDescription,
      });
    } catch {
      if (this.sid === sid) {
        this.teardown("relay", false, true);
      }
    }
  }

  private async handleSignal(msg: RtcSignalMessage): Promise<void> {
    if (this.disposed || !msg || !msg.type) return;

    if (msg.type === "rtc-offer") {
      if (!msg.from || !msg.sdp || !msg.sid) return;
      if (this.peerId && this.peerId !== msg.from) return;

      this.teardown("probing", false, false);
      const sid = String(msg.sid);
      try {
        const pc = this.createPeerConnection(msg.from, sid);
        pc.ondatachannel = (ev) => this.attachDataChannel(ev.channel, sid);
        this.scheduleTimeout(sid);

        await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        if (this.sid !== sid) return;
        this.remoteDescSet = true;
        await this.drainPendingIce(sid);

        const answer = await pc.createAnswer();
        if (this.sid !== sid) return;
        await pc.setLocalDescription(answer);
        this.sendSignal({
          type: "rtc-answer",
          to: msg.from,
          sid,
          sdp: pc.localDescription,
        });
      } catch {
        if (this.sid === sid) {
          this.teardown("relay", false, true);
        }
      }
      return;
    }

    if (msg.type === "rtc-answer") {
      if (!this.pc || !msg.sdp || msg.sid !== this.sid || msg.from !== this.peerId) return;
      try {
        await this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp));
        if (this.sid !== msg.sid) return;
        this.remoteDescSet = true;
        await this.drainPendingIce(msg.sid);
      } catch {
        if (this.sid === msg.sid) {
          this.teardown("relay", false, true);
        }
      }
      return;
    }

    if (msg.type === "rtc-ice") {
      if (!this.pc || msg.sid !== this.sid || msg.from !== this.peerId) return;
      const cand = msg.candidate === undefined ? null : msg.candidate;
      if (!this.remoteDescSet) {
        this.pendingRemoteIce.push(cand);
        return;
      }
      await this.addRemoteIce(this.pc, cand);
      return;
    }

    if (msg.type === "rtc-bye") {
      if (msg.sid && this.sid && msg.sid !== this.sid) return;
      this.teardown("relay", false, true);
      return;
    }

    if (msg.type === "rtc-reprobe") {
      if (this.status === "open" || !msg.from || msg.from !== this.peerId) return;
      if (this.selfClientId && this.selfClientId < msg.from) {
        this.teardown("probing", false, true);
        void this.startOffer(msg.from, Boolean(msg.silent));
      }
    }
  }
}
