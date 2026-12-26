import Foundation
import Security

/// The keychain items the app and its Notification Service Extension share: this install's key
/// ("key": the P-256 private key's 32 bytes, then the 16-byte auth secret) and the names of each
/// paired engine's bots ("names.<engineId>"; an older build kept one engine's, as "names"). They live in the access group the build names in Info.plist, which
/// apps/mobile/config/with-briefs.mjs adds only with EXPO_PUBLIC_CLAWTRATE_BRIEFS; a build without it has
/// none. The extension compiles this same file.
enum BriefKeychain {
  static let group = Bundle.main.object(forInfoDictionaryKey: "ClawtrateBriefsGroup") as? String

  struct Failed: Error { let status: OSStatus }

  private static func item(_ account: String?, _ group: String) -> [String: Any] {
    var item: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "dev.clawtrate.mobile.briefs",
      kSecAttrAccessGroup as String: group,
    ]
    if let account { item[kSecAttrAccount as String] = account }
    return item
  }

  static func read(_ account: String) -> Data? {
    guard let group else { return nil }
    var query = item(account, group)
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess else { return nil }
    return result as? Data
  }

  static func write(_ account: String, _ data: Data) throws {
    guard let group else { throw Failed(status: errSecMissingEntitlement) }
    SecItemDelete(item(account, group) as CFDictionary)
    var added = item(account, group)
    added[kSecValueData as String] = data
    // The extension runs while the phone is locked, once it has been unlocked since it started.
    added[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(added as CFDictionary, nil)
    guard status == errSecSuccess else { throw Failed(status: status) }
  }

  /// With no account, every item: the key and each engine's names.
  static func delete(_ account: String?) {
    guard let group else { return }
    SecItemDelete(item(account, group) as CFDictionary)
  }
}
