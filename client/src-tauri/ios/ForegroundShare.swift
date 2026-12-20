import Foundation
import ReplayKit
import UIKit

/// Capture begins only after an explicit user action and ReplayKit consent.
/// This adapter shares while the app is in the foreground.
final class YunshuForegroundShare {
    static let shared = YunshuForegroundShare()
    private let recorder = RPScreenRecorder.shared()
    private let mediaQueue = DispatchQueue(label: "yunshu.foreground.media")
    private var runner: HostRunner?
    private var mediaAttempt: Int?
    private var observer: NSObjectProtocol?
    private var generation = 0
    private var pending = false
    private var stopping = false
    private var captureError: String?

    func start(server: String, fingerprint: String) -> Int32 {
        guard Thread.isMainThread, !pending, !stopping, mediaQueue.sync(execute: { self.runner == nil }) else { return 0 }
        guard !server.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              recorder.isAvailable else {
            captureError = "Screen capture is unavailable. Check the relay settings and try again."
            return 0
        }
        generation += 1
        let attempt = generation
        pending = true
        captureError = nil
        observer = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.stop() }
        recorder.startCapture { [weak self] sample, type, error in
            guard let self else { return }
            if error != nil {
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.generation == attempt else { return }
                    self.captureError = "Screen recording ended."
                    self.stop()
                }
                return
            }
            self.mediaQueue.sync {
                guard self.mediaAttempt == attempt, let host = self.runner else { return }
                switch type {
                case .video: host.pushVideo(sample)
                case .audioApp: host.pushAudio(sample)
                default: break
                }
            }
        } completionHandler: { [weak self] error in
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.pending = false
                guard self.generation == attempt else {
                    self.finishRecording()
                    return
                }
                guard error == nil, UIApplication.shared.applicationState == .active else {
                    self.captureError = "Screen recording was declined or interrupted."
                    self.stop()
                    return
                }
                // Starting the host after consent keeps its code and services private until then.
                let host = HostRunner()
                host.onFail = { [weak self] _ in
                    DispatchQueue.main.async { [weak self] in
                        guard let self, self.generation == attempt else { return }
                        self.captureError = "Screen sharing stopped because the host could not continue."
                        self.stop()
                    }
                }
                host.start(server: server, fingerprint: fingerprint)
                self.mediaQueue.sync { self.runner = host; self.mediaAttempt = attempt }
            }
        }
        return 1
    }

    func stop() {
        guard Thread.isMainThread else { return }
        generation += 1
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        mediaQueue.sync {
            self.mediaAttempt = nil
            self.runner?.stop()
            self.runner = nil
        }
        // A pending consent result still owns ReplayKit until its callback completes.
        if !pending { finishRecording() }
    }

    private func finishRecording() {
        guard !stopping else { return }
        guard recorder.isRecording else { return }
        stopping = true
        recorder.stopCapture { [weak self] _ in
            DispatchQueue.main.async { self?.stopping = false }
        }
    }

    func copyState(into buffer: UnsafeMutablePointer<UInt8>?, capacity: Int) -> Int32 {
        let active = mediaQueue.sync { self.runner != nil } && recorder.isRecording
        let live = active ? (HostLive.load() ?? HostLive()) : HostLive()
        let payload: [String: Any] = [
            "localCode": SavedHostCode.load().map { String(format: "%06d", $0.code) } as Any? ?? NSNull(),
            "localHostKey": IdentityStore.publicKey as Any? ?? NSNull(),
            "running": active && live.running,
            "capturing": active || pending || stopping,
            "server": live.server,
            "serverProblem": live.serverProblem as Any? ?? NSNull(),
            "code": active ? (live.code.map { String(format: "%06d", $0) } as Any? ?? NSNull()) : NSNull(),
            "pairingCode": active ? (live.pairingCode as Any? ?? NSNull()) : NSNull(),
            "pairingLocked": live.pairingLocked,
            "pairedCount": live.pairedCount,
            "viewerCount": live.viewers.count,
            "error": captureError as Any? ?? NSNull()
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let buffer, capacity >= data.count else { return -1 }
        data.copyBytes(to: buffer, count: data.count)
        return Int32(data.count)
    }
}

// Device lists need the persistent public code even when capture is stopped.
@_cdecl("yunshu_ios_host_code")
public func yunshuIOSHostCode() -> Int32 {
    guard let code = SavedHostCode.load()?.code, (100000...999999).contains(code) else { return 0 }
    return Int32(code)
}

@_cdecl("yunshu_ios_foreground_share_start")
public func yunshuIOSForegroundShareStart(_ server: UnsafePointer<CChar>?, _ fingerprint: UnsafePointer<CChar>?) -> Int32 {
    guard let server else { return 0 }
    return YunshuForegroundShare.shared.start(server: String(cString: server), fingerprint: fingerprint.map { String(cString: $0) } ?? "")
}

@_cdecl("yunshu_ios_foreground_share_stop")
public func yunshuIOSForegroundShareStop() { YunshuForegroundShare.shared.stop() }

@_cdecl("yunshu_ios_foreground_share_state")
public func yunshuIOSForegroundShareState(_ buffer: UnsafeMutablePointer<UInt8>?, _ capacity: Int) -> Int32 {
    return YunshuForegroundShare.shared.copyState(into: buffer, capacity: capacity)
}
