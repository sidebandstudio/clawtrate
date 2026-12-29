let decoder = JSONDecoder()
let saved = Data(#"""
  {"names":{"fern":"Fern"},"tasks":{"garden":"Garden walk"},"owners":{"garden":"fern"},
   "idle":"fern","asOf":1000,"sequence":10,
   "items":[{"botId":"fern","taskId":"garden","turnId":"first","state":"working","since":1}]}
  """#.utf8)
let date = Date(timeIntervalSince1970: 12345)
func snapshot(_ field: String, sequence: Int = 11) throws -> Kept.List {
  let json = #"{"engineId":"home","sequence":\#(sequence),"widgets":[]\#(field)}"#
  return try decoder.decode(Kept.List.self, from: Data(json.utf8))
}

let waiting = try snapshot(#","working":[{"botId":"fern","taskId":"garden","turnId":"next","state":"needsYou","since":42}]"#)
let changed = try decoder.decode(Working.self, from: waiting.updatedBoard(saved, at: date)!)
let old = try decoder.decode(Working.self, from: saved)
precondition(changed.names == old.names && changed.tasks == old.tasks && changed.owners == old.owners && changed.idle == old.idle)
precondition(changed.items.count == 1 && changed.items[0].turnId == "next" && changed.items[0].state == .needsYou)
precondition(changed.sequence == 11)
let behind = try snapshot(#","working":[]"#, sequence: 9)
precondition(behind.updatedBoard(saved, at: date) == nil)
let current = try snapshot(#","working":[]"#, sequence: 10)
precondition(current.updatedBoard(saved, at: date) != nil)
precondition(Kept.envelopes(Data(#"{"sealed":"one"}"#.utf8)).isEmpty)
precondition(Kept.envelopes(Data(#"{"sealed":["one",null,42,"two"]}"#.utf8)) == ["one","two"])
precondition(Kept.envelopes(Data(#"{"sealed":["a","b","c","d","e"]}"#.utf8)).isEmpty)
let oversized = String(repeating: "a", count: 65537)
precondition(Kept.envelopes(Data(#"{"sealed":["\#(oversized)","ok"]}"#.utf8)) == ["ok"])
precondition(changed.asOf == 12345000 && changed.confirmed == date)
precondition(waiting.updatedBoard(nil, at: date) == nil)
let absent = try snapshot("")
precondition(absent.updatedBoard(saved, at: date) == nil)
let finished = try snapshot(#","working":[]"#)
let quiet = try decoder.decode(Working.self, from: finished.updatedBoard(saved, at: date)!)
precondition(quiet.items.isEmpty)
print("Updated, kept names, ended")

let compressed = Data(base64Encoded: "q1ZKzUvPzEv1TFGyUsrIz01V0lEqLkksKklNcSxRsjIyMDAACqQWlqbmJacqWRnrKJVnpqSnlhQrWUXHAjn5RdmZeekgTi0A")!
let restored = try decoder.decode(Kept.List.self, from: Kept.inflate(compressed))
let reset = restored.updatedBoard(saved, at: date)!
let previous = try snapshot(#","startedAt":1000,"working":[]"#, sequence: 50)
precondition(previous.updatedBoard(reset, at: date) == nil)
let delayed = try snapshot(#","startedAt":2000,"working":[]"#, sequence: 2)
precondition(delayed.updatedBoard(reset, at: date) == nil)
precondition(changed.expires == date.addingTimeInterval(3600))
