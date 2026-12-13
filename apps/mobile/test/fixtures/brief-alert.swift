// Run after BriefAlert.swift: `xcrun swift - <key JSON> <brief sealed to it>`. It prints one line
// for each case.

func rfc(_ text: String) -> Data {
  var base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
  return Data(base64Encoded: base64)!
}

// RFC 8291, section 5: the receiver's key and auth secret, and the body the example sends.
let example = BriefKey(
  privateKey: try! P256.KeyAgreement.PrivateKey(
    rawRepresentation: rfc("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94")),
  auth: rfc("BTBZMqHH6r4Tts7J_aSIgg"))
let exampleBody =
  "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
print("rfc", openBrief(exampleBody, with: example) ?? "nil")

let key = BriefKey(json: Data(CommandLine.arguments[1].utf8))!
let brief = CommandLine.arguments[2]
func show(_ alert: (title: String?, body: String)) -> String { "\(alert.title ?? "nil") | \(alert.body)" }
print("off", show(briefAlert(sentence: "Finished.", botName: "Otto", showWords: false, brief: brief, key: key)))
print("on", show(briefAlert(sentence: "Finished.", botName: "Otto", showWords: true, brief: brief, key: key)))
var broken = Array(brief)
broken[broken.count - 3] = broken[broken.count - 3] == "A" ? "B" : "A"
print("tampered", show(briefAlert(sentence: "Finished.", botName: "Otto", showWords: true, brief: String(broken), key: key)))
print("other key", show(briefAlert(sentence: "Finished.", botName: "Otto", showWords: true, brief: brief, key: example)))
print("no brief", show(briefAlert(sentence: "Has a question for you.", botName: nil, showWords: true, brief: nil, key: key)))
print("not base64", show(briefAlert(sentence: "Finished.", botName: "Otto", showWords: true, brief: "%%", key: key)))
print("unreadable key", BriefKey(json: Data("{\"d\":\"AAAA\",\"auth\":\"AAAA\"}".utf8)) == nil)
