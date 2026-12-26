import CryptoKit
import Foundation
import UserNotifications

/// Writes a notification's words from its sealed brief (docs/design/push.md, option B), and its
/// title from the names the app keeps for each engine's bots, since the engine sends none. Anything
/// missing or that won't open leaves the sender's fixed words as they came.
final class NotificationService: UNNotificationServiceExtension {
  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    let content = request.content
    guard let shown = content.mutableCopy() as? UNMutableNotificationContent,
      let brief = content.userInfo["brief"] as? String,
      let stored = BriefKeychain.read("key"), stored.count == 48,
      let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: stored.prefix(32)),
      let text = Brief.open(brief, key: key, auth: stored.suffix(16))
    else { return contentHandler(content) }
    shown.body = text
    if let engineId = content.userInfo["engineId"] as? String,
      let botId = content.userInfo["botId"] as? String,
      let name = Brief.botName(engineId: engineId, botId: botId, kept: BriefKeychain.read)
    {
      shown.title = name
    }
    contentHandler(shown)
  }
}
