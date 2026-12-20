import Foundation
import Observation
import Security

enum UnlockMethod: String, CaseIterable, Codable, Identifiable {
    case automatic = "auto"
    case pin
    case password

    var id: String { rawValue }
}

struct UnlockPreferences: Codable, Equatable {
    var method: UnlockMethod
    var autoUnlock: Bool
    var submit: Bool
}

struct UnlockCredential: Codable, Equatable {
    var hostKey: String
    var secret: String
    var preferences: UnlockPreferences
}

/// Keeps the remote computer's unlock secret in this device's non-synchronizing Keychain.
@Observable
final class UnlockVault {
    private(set) var revision = 0

    @ObservationIgnored private let service = "app.airhand.ios.remote-unlock.v1"
    @ObservationIgnored private let keychainQueue = DispatchQueue(label: "app.airhand.unlock-keychain", qos: .userInitiated)
    @ObservationIgnored private let cacheLock = NSLock()
    @ObservationIgnored private var loadedAccounts = Set<String>()
    @ObservationIgnored private var cachedCredentials: [String: UnlockCredential] = [:]

    func isLoaded(code: String) -> Bool {
        guard let account = Self.account(code) else { return false }
        cacheLock.lock()
        defer { cacheLock.unlock() }
        return loadedAccounts.contains(account)
    }

    func cachedCredential(code: String, hostKey: String) -> UnlockCredential? {
        guard let account = Self.account(code), Self.validHostKey(hostKey) else { return nil }
        _ = revision
        cacheLock.lock()
        defer { cacheLock.unlock() }
        guard loadedAccounts.contains(account),
              let credential = cachedCredentials[account],
              credential.hostKey.caseInsensitiveCompare(hostKey) == .orderedSame else { return nil }
        return credential
    }

    func hasCredential(code: String, hostKey: String?) -> Bool {
        guard let hostKey else { return false }
        return cachedCredential(code: code, hostKey: hostKey) != nil
    }

    func load(code: String, hostKey: String) async -> UnlockCredential? {
        guard let account = Self.account(code), Self.validHostKey(hostKey) else { return nil }
        if isLoaded(code: code) { return cachedCredential(code: code, hostKey: hostKey) }

        return await withCheckedContinuation { continuation in
            keychainQueue.async {
                let (status, data) = Self.readItem(service: self.service, account: account)
                let credential = data.flatMap { try? JSONDecoder().decode(UnlockCredential.self, from: $0) }
                DispatchQueue.main.async {
                    if status == errSecSuccess || status == errSecItemNotFound {
                        self.cacheLock.lock()
                        self.loadedAccounts.insert(account)
                        if let credential {
                            self.cachedCredentials[account] = credential
                        } else {
                            self.cachedCredentials.removeValue(forKey: account)
                        }
                        self.cacheLock.unlock()
                        self.revision &+= 1
                    }
                    let matched = credential.flatMap {
                        $0.hostKey.caseInsensitiveCompare(hostKey) == .orderedSame ? $0 : nil
                    }
                    continuation.resume(returning: matched)
                }
            }
        }
    }

    func save(code: String, hostKey: String, secret: String, preferences: UnlockPreferences) async -> Bool {
        guard let account = Self.account(code), Self.validHostKey(hostKey),
              !secret.isEmpty, secret.utf8.count <= 256,
              !secret.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { return false }

        let credential = UnlockCredential(hostKey: hostKey.lowercased(), secret: secret, preferences: preferences)
        guard let data = try? JSONEncoder().encode(credential) else { return false }
        return await withCheckedContinuation { continuation in
            keychainQueue.async {
                let saved = Self.writeItem(service: self.service, account: account, data: data)
                DispatchQueue.main.async {
                    if saved {
                        self.cacheLock.lock()
                        self.loadedAccounts.insert(account)
                        self.cachedCredentials[account] = credential
                        self.cacheLock.unlock()
                        self.revision &+= 1
                    }
                    continuation.resume(returning: saved)
                }
            }
        }
    }

    func updatePreferences(code: String, hostKey: String, preferences: UnlockPreferences) async -> Bool {
        guard let existing = await load(code: code, hostKey: hostKey) else { return false }
        return await save(code: code, hostKey: hostKey, secret: existing.secret, preferences: preferences)
    }

    func remove(code: String) async -> Bool {
        guard let account = Self.account(code) else { return false }
        return await withCheckedContinuation { continuation in
            keychainQueue.async {
                let status = Self.deleteItem(service: self.service, account: account)
                let removed = status == errSecSuccess || status == errSecItemNotFound
                DispatchQueue.main.async {
                    if removed {
                        self.cacheLock.lock()
                        self.loadedAccounts.insert(account)
                        self.cachedCredentials.removeValue(forKey: account)
                        self.cacheLock.unlock()
                        self.revision &+= 1
                    }
                    continuation.resume(returning: removed)
                }
            }
        }
    }

    func clear() async -> Bool {
        return await withCheckedContinuation { continuation in
            keychainQueue.async {
                let status = Self.deleteAllItems(service: self.service)
                let removed = status == errSecSuccess || status == errSecItemNotFound
                DispatchQueue.main.async {
                    if removed {
                        self.cacheLock.lock()
                        self.loadedAccounts.removeAll()
                        self.cachedCredentials.removeAll()
                        self.cacheLock.unlock()
                        self.revision &+= 1
                    }
                    continuation.resume(returning: removed)
                }
            }
        }
    }

    private static func baseQuery(service: String, account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private static func readItem(service: String, account: String) -> (OSStatus, Data?) {
        var query = baseQuery(service: service, account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        return (status, status == errSecSuccess ? result as? Data : nil)
    }

    private static func writeItem(service: String, account: String, data: Data) -> Bool {
        let query = baseQuery(service: service, account: account)
        let values = [kSecValueData as String: data]
        let status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecSuccess { return true }
        guard status == errSecItemNotFound else { return false }
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        return SecItemAdd(item as CFDictionary, nil) == errSecSuccess
    }

    private static func deleteItem(service: String, account: String) -> OSStatus {
        SecItemDelete(baseQuery(service: service, account: account) as CFDictionary)
    }

    private static func deleteAllItems(service: String) -> OSStatus {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
        ]
        return SecItemDelete(query as CFDictionary)
    }

    private static func account(_ code: String) -> String? {
        Code.parse(code)
    }

    private static func validHostKey(_ key: String) -> Bool {
        key.utf8.count == 64 && key.utf8.allSatisfy { (48...57).contains($0) || (65...70).contains($0) || (97...102).contains($0) }
    }
}
