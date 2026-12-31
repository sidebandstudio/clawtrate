import CryptoKit
import ExpoModulesCore
import Foundation

/// This install's key for its notifications' briefs (docs/design/push.md, option B), made and kept
/// here so its private half never reaches JavaScript, which gets only what `device.push.set`
/// takes: the public key and the auth secret, base64url (`src/host/push.ts`).
public final class ClawtrateBriefsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtrateBriefs")

    AsyncFunction("key") { () throws -> [String: String] in
      var stored = BriefKeychain.read("key") ?? Data()
      if stored.count != 48 {
        let auth = SymmetricKey(size: .init(bitCount: 128)).withUnsafeBytes { Data($0) }
        stored = P256.KeyAgreement.PrivateKey().rawRepresentation + auth
        try BriefKeychain.write("key", stored)
      }
      let key = try P256.KeyAgreement.PrivateKey(rawRepresentation: stored.prefix(32))
      return [
        "p256dh": Self.base64url(key.publicKey.x963Representation),
        "auth": Self.base64url(stored.suffix(16)),
      ]
    }

    AsyncFunction("names") { (engineId: String, json: String) throws in
      try BriefKeychain.write("names.\(engineId)", Data(json.utf8))
      // An older build's one engine's names: each connected engine writes its own from now on.
      BriefKeychain.delete("names")
    }

    AsyncFunction("forgetNames") { (engineId: String) -> Void in
      BriefKeychain.delete("names.\(engineId)")
    }

    AsyncFunction("forget") { () -> Void in
      BriefKeychain.delete("key")
      BriefKeychain.delete("names")
      for account in BriefKeychain.accounts() where account.hasPrefix("names.") {
        BriefKeychain.delete(account)
      }
    }
  }

  private static func base64url(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
