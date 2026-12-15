// Opens the brief the engine's own sealBrief made (brief-vector.json) as the extension does, and
// with another key, which the extension must leave.
let vector = try! JSONSerialization.jsonObject(
  with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! [String: String]
let key = try! P256.KeyAgreement.PrivateKey(
  rawRepresentation: Brief.base64url(vector["phonePrivate"]!)!)
let auth = Brief.base64url(vector["auth"]!)!
print("opened", Brief.open(vector["sealed"]!, key: key, auth: auth) ?? "nil")
print("wrong key", Brief.open(vector["sealed"]!, key: P256.KeyAgreement.PrivateKey(), auth: auth) ?? "nil")
