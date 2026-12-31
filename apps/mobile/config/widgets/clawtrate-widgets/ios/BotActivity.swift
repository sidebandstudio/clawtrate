import ActivityKit
import CryptoKit
import Foundation
#if canImport(ClawtrateBriefs)
import ClawtrateBriefs
#endif

enum RunState: String, Codable {
  case working, needsYou, done, stopped, failed
}

struct BotActivity: ActivityAttributes, Hashable {
  let engineId: String
  let botId: String
  let taskId: String
  let turnId: String

  struct ContentState: Codable, Hashable {
    let state: RunState
    let since: Double
    // Make a local redraw distinct from the last update. Only the Keychain decides what shows.
    var showWords: Bool?
  }
}

extension BotActivity {
  private struct Target: Decodable {
    let engineId, botId, taskId, turnId: String
  }

  private struct Sealed: Decodable { let route: String }

  init(from decoder: Decoder) throws {
    let target: Target
    if let sealed = try? Sealed(from: decoder) {
      guard let bytes = BriefKeychain.read("key"), bytes.count == 48,
        let key = try? P256.KeyAgreement.PrivateKey(rawRepresentation: bytes.prefix(32)),
        let data = Brief.openData(sealed.route, key: key, auth: bytes.suffix(16))
      else {
        throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "No activity route"))
      }
      target = try JSONDecoder().decode(Target.self, from: data)
    } else {
      target = try Target(from: decoder)
    }
    self.init(engineId: target.engineId, botId: target.botId, taskId: target.taskId, turnId: target.turnId)
  }
}
