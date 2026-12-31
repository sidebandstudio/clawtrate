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
    // A reload that hides words must not wait for a refresh already in flight.
    guard WidgetSnapshot.showsWords(read: BriefKeychain.read) else { return }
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

        guard let board = list.updatedBoard(WidgetSnapshot.read(engineId)?.board, at: .now),
          let item = try? WidgetSnapshot(board: board, list: snapshot)
        else { continue }
        try? item.publish(engineId)
        if BriefKeychain.read("widgetPush.\(engineId)") != data || BriefKeychain.read("key") != stored {
          BriefKeychain.delete(item.account(engineId))
          WidgetCenter.shared.reloadAllTimelines()
        }
      }
    }
  }
}
