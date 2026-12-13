import Security
import UserNotifications

/// Writes each notification from the engine (docs/design/push.md, option B): it names the bot from
/// the app's own list and, while "Show what bots say" is on, shows the brief the engine sealed to
/// this install. What it reads, the app keeps in the keychain group they share (`host/push.ts`).
final class NotificationService: UNNotificationServiceExtension {
  private var deliver: ((UNNotificationContent) -> Void)?
  private var fallback: UNNotificationContent?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    deliver = contentHandler
    fallback = request.content
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      return contentHandler(request.content)
    }
    let info = request.content.userInfo
    let names = shared("bot-names").flatMap {
      try? JSONSerialization.jsonObject(with: $0) as? [String: [String: String]]
    }
    let alert = briefAlert(
      sentence: content.body,
      botName: names?[info["engineId"] as? String ?? ""]?[info["botId"] as? String ?? ""],
      showWords: shared("show-words") == Data("on".utf8),
      brief: info["brief"] as? String,
      key: shared("brief-key").flatMap(BriefKey.init(json:)))
    if let title = alert.title { content.title = title }
    content.body = alert.body
    deliver = nil
    contentHandler(content)
  }

  // Out of time: iOS shows the sentence the sender wrote.
  override func serviceExtensionTimeWillExpire() {
    if let deliver, let fallback { deliver(fallback) }
    deliver = nil
  }
}

/// The App Group both targets share, as their keychain access group, and the app's service.
private let group = "group.dev.clawtrate.mobile"
/// expo-secure-store adds ":no-auth" to the service of an item that needs no authentication.
private let service = "dev.clawtrate.mobile.push:no-auth"

private func shared(_ name: String) -> Data? {
  let query: [CFString: Any] = [
    kSecClass: kSecClassGenericPassword,
    kSecAttrService: service,
    kSecAttrAccount: Data(name.utf8),
    kSecAttrAccessGroup: group,
    kSecReturnData: true,
    kSecMatchLimit: kSecMatchLimitOne,
  ]
  var found: AnyObject?
  guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess else { return nil }
  return found as? Data
}
