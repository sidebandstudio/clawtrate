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
      guard status == 200 else { continue }
      for sealed in Kept.envelopes(body) {
        guard let bytes = Brief.openData(sealed, key: key, auth: stored.suffix(16)),
          let snapshot = try? Kept.inflate(bytes),
          let list = try? JSONDecoder().decode(Kept.List.self, from: snapshot),
          let engineId = list.engineId, BriefKeychain.read("key") == stored,
          BriefKeychain.read("widgetPush.\(engineId)") == data
        else { continue }

        // Repeated fetches of the same snapshot must not restart the clock.
        let seen = "widgetSeen.\(engineId)"
        let digest = Data(SHA256.hash(data: Data(sealed.utf8)))
        let board = "working.\(engineId)"
        guard BriefKeychain.read(seen) != digest,
          let updated = list.updatedBoard(BriefKeychain.read(board), at: .now)
        else { continue }
        let widgets = "widgets.\(engineId)"
        // Forget can run in the app between checking the registration and writing the last item.
        defer {
          if BriefKeychain.read("widgetPush.\(engineId)") == nil {
            for item in [widgets, board, seen] { BriefKeychain.delete(item) }
          }
        }
        do {
          try BriefKeychain.write(widgets, snapshot)
          try BriefKeychain.write(board, updated)
          try BriefKeychain.write(seen, digest)
        } catch { continue }
      }
    }
  }
}
