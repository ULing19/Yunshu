import Foundation

/// The containing app issues a single-use invitation after its account check.
/// A broadcast started from Control Center alone has no pending invitation.
struct BroadcastAuthorization: Codable {
    let id: String
    let created: TimeInterval
    let expires: TimeInterval
    let server: String
    let fingerprint: String
    let pairingLease: String?

    private static let invitation = "broadcast-invitation.json"
    private static let authorization = "broadcast-id.json"
    static let lifetime: TimeInterval = 90

    static func issue(server: String, fingerprint: String, expires: TimeInterval, pairingLease: String?,
                      in directory: URL = SharedStore.dir) throws -> BroadcastAuthorization {
        let permit = BroadcastAuthorization(id: UUID().uuidString, created: Date().timeIntervalSince1970,
                                             expires: expires, server: server, fingerprint: fingerprint, pairingLease: pairingLease)
        let encoder = JSONEncoder()
        try encoder.encode(permit.id).write(to: directory.appendingPathComponent(authorization), options: [.atomic, .completeFileProtection])
        do {
            try encoder.encode(permit).write(to: directory.appendingPathComponent(invitation), options: [.atomic, .completeFileProtection])
        } catch {
            revoke(in: directory)
            throw error
        }
        return permit
    }

    static func currentID(in directory: URL = SharedStore.dir) -> String? {
        guard let data = try? Data(contentsOf: directory.appendingPathComponent(authorization)) else { return nil }
        return try? JSONDecoder().decode(String.self, from: data)
    }

    static func consume(in directory: URL = SharedStore.dir, now: TimeInterval = Date().timeIntervalSince1970) -> BroadcastAuthorization? {
        let file = directory.appendingPathComponent(UUID().uuidString)
        let fm = FileManager.default
        do {
            try fm.moveItem(at: directory.appendingPathComponent(invitation), to: file)
            defer { try? fm.removeItem(at: file) }
            let permit = try JSONDecoder().decode(Self.self, from: Data(contentsOf: file))
            guard permit.id == currentID(in: directory), now >= permit.created, now - permit.created <= lifetime,
                  now < permit.expires, !permit.server.isEmpty else { return nil }
            return permit
        } catch {
            return nil
        }
    }

    static func revoke(in directory: URL = SharedStore.dir) {
        for name in [authorization, invitation] {
            try? FileManager.default.removeItem(at: directory.appendingPathComponent(name))
        }
    }
}
