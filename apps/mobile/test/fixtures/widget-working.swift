let decoder = JSONDecoder()
let saved = Data(#"""
  {"names":{"fern":"Fern"},"tasks":{"garden":"Garden walk"},"owners":{"garden":"fern"},
   "idle":"fern","asOf":1000,
   "items":[{"botId":"fern","taskId":"garden","turnId":"first","state":"working","since":1}]}
  """#.utf8)
let date = Date(timeIntervalSince1970: 12345)
func snapshot(_ field: String) throws -> Kept.List {
  let json = #"{"engineId":"home","widgets":[]\#(field)}"#
  return try decoder.decode(Kept.List.self, from: Data(json.utf8))
}

let waiting = try snapshot(#","working":[{"botId":"fern","taskId":"garden","turnId":"next","state":"needsYou","since":42}]"#)
let changed = try decoder.decode(Working.self, from: waiting.updatedBoard(saved, at: date)!)
let old = try decoder.decode(Working.self, from: saved)
precondition(changed.names == old.names && changed.tasks == old.tasks && changed.owners == old.owners && changed.idle == old.idle)
precondition(changed.items.count == 1 && changed.items[0].turnId == "next" && changed.items[0].state == .needsYou)
precondition(changed.asOf == 12345000 && changed.confirmed == date)
precondition(waiting.updatedBoard(nil, at: date) == nil)
let absent = try snapshot("")
precondition(absent.updatedBoard(saved, at: date) == nil)
let finished = try snapshot(#","working":[]"#)
let quiet = try decoder.decode(Working.self, from: finished.updatedBoard(saved, at: date)!)
precondition(quiet.items.isEmpty)
print("Updated, kept names, ended")
