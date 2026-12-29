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

  @MainActor private static var pending: Task<Void, Never>?

  @MainActor static func fetch() async {
    if let pending { return await pending.value }
    let task = Task { await refresh() }
    pending = task
    await task.value
    pending = nil
  }

  private static func refresh() async {
    guard let stored = BriefKeychain.read("key"), stored.count == 48,
      let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: stored.prefix(32))
    else { return }
    var fetched = Set<Data>()
    for account in BriefKeychain.accounts() where account.hasPrefix("widgetPush.") {
      guard let data = BriefKeychain.read(account), fetched.insert(data).inserted,
        let info = try? JSONDecoder().decode(Self.self, from: data)
      else { continue }
      var request = URLRequest(url: info.sender.appendingPathComponent("widgets"), timeoutInterval: 5)
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try? JSONEncoder().encode(["address": info.address])
      guard let (body, response) = try? await URLSession.shared.data(for: request),
        let status = (response as? HTTPURLResponse)?.statusCode,
        BriefKeychain.read(account) == data
      else { continue }
      if status == 410 {
        for item in BriefKeychain.accounts() where item.hasPrefix("widgetPush.") && BriefKeychain.read(item) == data {
          BriefKeychain.delete(item)
        }
      }
      guard status == 200, body.count <= 66000,
        let sealed = try? JSONDecoder().decode([String: String].self, from: body)["sealed"],
        let text = Brief.open(sealed, key: key, auth: stored.suffix(16))
      else { continue }
      let snapshot = Data(text.utf8)
      guard let list = try? JSONDecoder().decode(Kept.List.self, from: snapshot),
        let engineId = list.engineId, BriefKeychain.read("key") == stored,
        BriefKeychain.read("widgetPush.\(engineId)") == data
      else { continue }

      // The sender returns the same sealed snapshot until the next change. Reading it again
      // must not restart the clock or overwrite a newer update from the app.
      let seen = "widgetSeen.\(engineId)"
      let digest = Data(SHA256.hash(data: Data(sealed.utf8)))
      guard BriefKeychain.read(seen) != digest else { continue }
      let board = "working.\(engineId)"
      do {
        try BriefKeychain.write("widgets.\(engineId)", snapshot)
        if let updated = list.updatedBoard(BriefKeychain.read(board), at: .now) {
          try BriefKeychain.write(board, updated)
        }
        try BriefKeychain.write(seen, digest)
      } catch { continue }
    }
  }
}
