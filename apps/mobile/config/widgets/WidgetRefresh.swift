import CryptoKit
import Foundation
import WidgetKit

@available(iOS 26, *)
struct WidgetPush: WidgetPushHandler {
  func pushTokenDidChange(_ pushInfo: WidgetPushInfo, widgets: [WidgetInfo]) {
    try? BriefKeychain.write("widgetToken", pushInfo.token)
  }
}

struct WidgetRefresh: Decodable {
  let sender: URL
  let address: String

  static func fetch() async {
    guard let stored = BriefKeychain.read("key"), stored.count == 48,
      let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: stored.prefix(32))
    else { return }
    let accounts = BriefKeychain.accounts().filter { $0.hasPrefix("widgetPush.") }
    for account in accounts {
      guard let data = BriefKeychain.read(account),
        let info = try? JSONDecoder().decode(Self.self, from: data)
      else { continue }
      let engineId = String(account.dropFirst("widgetPush.".count))
      var request = URLRequest(url: info.sender.appendingPathComponent("widgets"), timeoutInterval: 5)
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try? JSONEncoder().encode(["address": info.address])
      guard let (body, response) = try? await URLSession.shared.data(for: request),
        let status = (response as? HTTPURLResponse)?.statusCode,
        BriefKeychain.read(account) == data
      else { continue }
      if status == 410 { BriefKeychain.delete(account) }
      guard status == 200, body.count <= 66000,
        let sealed = try? JSONDecoder().decode([String: String].self, from: body)["sealed"],
        let text = Brief.open(sealed, key: key, auth: stored.suffix(16))
      else { continue }
      let snapshot = Data(text.utf8)
      guard let list = try? JSONDecoder().decode(Kept.List.self, from: snapshot),
        list.engineId == engineId || (list.engineId == nil && accounts.count == 1), BriefKeychain.read("key") == stored,
        BriefKeychain.read(account) == data
      else { continue }
      try? BriefKeychain.write("widgets.\(engineId)", snapshot)
    }
  }
}
