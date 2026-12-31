import CryptoKit
import Foundation

/// Opens a brief the engine sealed to this phone's key (packages/engine/src/devices/brief.ts):
/// RFC 8291's `aes128gcm` body, as base64url, holding one record. Nil for anything else, so the
/// notification keeps the sender's fixed words.
enum Brief {
  private struct Names: Decodable {
    let engineId: String
    let names: [String: String]
  }

  /// The name of the bot an engine's notification is from, in what the app keeps for that engine,
  /// else in the one engine's names an older build kept, which the app removes at its next write.
  static func botName(engineId: String, botId: String, kept: (String) -> Data?) -> String? {
    guard let data = kept("names.\(engineId)") ?? kept("names"),
      let stored = try? JSONDecoder().decode(Names.self, from: data), stored.engineId == engineId
    else { return nil }
    return stored.names[botId]
  }

  static func open(_ body: String, key: P256.KeyAgreement.PrivateKey, auth: Data) -> String? {
    openData(body, key: key, auth: auth).flatMap { String(data: $0, encoding: .utf8) }
  }

  static func openData(_ body: String, key: P256.KeyAgreement.PrivateKey, auth: Data) -> Data? {
    guard let data = base64url(body), data.count > 21 + 65 + 16 else { return nil }
    let bytes = [UInt8](data)
    let salt = Data(bytes[0..<16])
    let recordSize = bytes[16..<20].reduce(0) { $0 << 8 | Int($1) }
    guard bytes[20] == 65 else { return nil }
    let theirs = Data(bytes[21..<86])
    let record = Data(bytes[86...])
    guard record.count <= recordSize,
      let sender = try? P256.KeyAgreement.PublicKey(x963Representation: theirs),
      let secret = try? key.sharedSecretFromKeyAgreement(with: sender)
    else { return nil }
    let ikm = secret.hkdfDerivedSymmetricKey(
      using: SHA256.self, salt: auth,
      sharedInfo: Data("WebPush: info\0".utf8) + key.publicKey.x963Representation + theirs,
      outputByteCount: 32)
    let derive = { (info: String, count: Int) in
      HKDF<SHA256>.deriveKey(
        inputKeyMaterial: ikm, salt: salt, info: Data(info.utf8), outputByteCount: count)
    }
    let cek = derive("Content-Encoding: aes128gcm\0", 16)
    let nonce = derive("Content-Encoding: nonce\0", 12).withUnsafeBytes { Data($0) }
    guard let sealed = try? AES.GCM.SealedBox(
        nonce: AES.GCM.Nonce(data: nonce), ciphertext: record.dropLast(16), tag: record.suffix(16)),
      let plain = try? AES.GCM.open(sealed, using: cek),
      // The last record ends with 0x02, then only padding.
      let end = plain.lastIndex(where: { $0 != 0 }), plain[end] == 2
    else { return nil }
    return plain[plain.startIndex..<end]
  }

  static func base64url(_ text: String) -> Data? {
    var plain = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    plain += String(repeating: "=", count: (4 - plain.count % 4) % 4)
    return Data(base64Encoded: plain)
  }
}
