import Foundation
import Security

/// The core's credentials, the engine session above all: one generic-password item per key,
/// readable only while the device is unlocked and never synced or restored to another device.
struct Keychain: Sendable {
  let service: String

  private func query(_ key: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: key,
    ]
  }

  func get(_ key: String) -> String? {
    var query = query(key)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var found: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess,
      let data = found as? Data
    else { return nil }
    return String(data: data, encoding: .utf8)
  }

  func set(_ key: String, _ value: String?) throws {
    let query = query(key)
    let deleted = SecItemDelete(query as CFDictionary)
    guard let value else {
      guard deleted == errSecSuccess || deleted == errSecItemNotFound else {
        throw KeychainError(status: deleted)
      }
      return
    }
    var item = query
    item[kSecValueData as String] = Data(value.utf8)
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    let added = SecItemAdd(item as CFDictionary, nil)
    guard added == errSecSuccess else { throw KeychainError(status: added) }
  }
}

struct KeychainError: Error, CustomStringConvertible {
  let status: OSStatus
  var description: String {
    "The Keychain refused the change (\(SecCopyErrorMessageString(status, nil) as String? ?? "\(status)"))."
  }
}

/// What the core keeps that is no secret, such as the machine's name from its last hello: one JSON
/// file in Application Support, read once and written whole on each change. Used on the core's
/// queue alone.
final class FileStore {
  private let file: URL
  private lazy var values: [String: String] =
    (try? JSONDecoder().decode([String: String].self, from: Data(contentsOf: file))) ?? [:]

  init(folder: URL) {
    file = folder.appending(path: "core.json")
  }

  func get(_ key: String) -> String? { values[key] }

  func set(_ key: String, _ value: String) throws {
    values[key] = value
    try FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try JSONEncoder().encode(values).write(to: file, options: .atomic)
  }
}
