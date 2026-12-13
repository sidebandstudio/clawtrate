import CryptoKit
import Foundation

/// This install's key for the briefs the engine seals to it (docs/design/push.md, option B).
struct BriefKey {
  let privateKey: P256.KeyAgreement.PrivateKey
  let auth: Data
}

extension BriefKey {
  /// From the keychain item the app writes (`host/push.ts`): JSON of base64, `{ d, auth }`.
  init?(json: Data) {
    guard let kept = try? JSONSerialization.jsonObject(with: json) as? [String: String],
      let d = kept["d"].flatMap({ Data(base64Encoded: $0) }),
      let auth = kept["auth"].flatMap({ Data(base64Encoded: $0) }), auth.count == 16,
      let privateKey = try? P256.KeyAgreement.PrivateKey(rawRepresentation: d)
    else { return nil }
    self.init(privateKey: privateKey, auth: auth)
  }
}

private func base64url(_ text: String) -> Data? {
  var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
  return Data(base64Encoded: base64)
}

/// RFC 8291's receiving side, with RFC 8188's one record: the words sealed in `brief`
/// (base64url), or nil for anything that isn't a brief sealed to `key`.
func openBrief(_ brief: String, with key: BriefKey) -> String? {
  guard let body = base64url(brief).map({ [UInt8]($0) }), body.count > 21 + 65 + 16,
    body[20] == 65
  else { return nil }
  let salt = Data(body[0..<16])
  let theirs = Data(body[21..<86])
  let record = body[86...]
  guard let sender = try? P256.KeyAgreement.PublicKey(x963Representation: theirs),
    let secret = try? key.privateKey.sharedSecretFromKeyAgreement(with: sender)
  else { return nil }
  let info = Data("WebPush: info\0".utf8) + key.privateKey.publicKey.x963Representation + theirs
  let ikm = secret.hkdfDerivedSymmetricKey(
    using: SHA256.self, salt: key.auth, sharedInfo: info, outputByteCount: 32)
  let derive = { (label: String, count: Int) in
    HKDF<SHA256>.deriveKey(
      inputKeyMaterial: ikm, salt: salt, info: Data("Content-Encoding: \(label)\0".utf8),
      outputByteCount: count)
  }
  let nonce = derive("nonce", 12).withUnsafeBytes { Data($0) }
  guard
    let box = try? AES.GCM.SealedBox(
      nonce: AES.GCM.Nonce(data: nonce), ciphertext: Data(record.dropLast(16)),
      tag: Data(record.suffix(16))),
    let padded = try? AES.GCM.open(box, using: derive("aes128gcm", 16)),
    // The last record ends with 0x02, then any padding of zeros.
    let end = padded.lastIndex(where: { $0 != 0 }), padded[end] == 2
  else { return nil }
  return String(data: padded[padded.startIndex..<end], encoding: .utf8)
}

/// What a notification says. The title is the bot's name from the phone's own list, since the
/// engine sends none. The text is the brief when the person turned on "Show what bots say" and it
/// opens, else option A's sentence, which the sender wrote and iOS shows if this never runs.
func briefAlert(
  sentence: String, botName: String?, showWords: Bool, brief: String?, key: BriefKey?
) -> (title: String?, body: String) {
  guard showWords, let brief, let key, let words = openBrief(brief, with: key), !words.isEmpty
  else { return (botName, sentence) }
  return (botName, words)
}
