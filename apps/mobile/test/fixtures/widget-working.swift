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

let waiting = try snapshot(#","asOf":12345000,"working":[{"botId":"fern","taskId":"garden","turnId":"next","state":"needsYou","since":42}]"#)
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

let spans = (0..<3).map { index -> ShownWidget.Moment in
  let start = Double(index) * 48000
  let span = MeterSpan(from: start, to: start + 48000)
  let meter = ShownBlock.meter(part: 0, span: span, ring: false, steps: 1, text: nil, tone: "tint")
  return ShownWidget.Moment(at: start, sizes: ["small": meter])
}
let series = ShownWidget(name: "Intervals", tint: "green", fill: "plain", asOf: 0, staleAt: nil, moments: spans)
let times = series.timeline(for: "small", after: Date(timeIntervalSince1970: 0))
for end in [48, 96, 144] {
  precondition(times.dates.contains(Date(timeIntervalSince1970: Double(end))))
}
precondition(times.reload != nil && times.dates.count <= 100)

let oldPush = try snapshot(#","startedAt":1000,"revision":500,"working":[]"#, sequence: 500)
let oldBoard = oldPush.updatedBoard(saved, at: date)!
let app = Data(#"{"names":{},"tasks":{},"owners":{},"items":[],"startedAt":2000,"revision":10,"sequence":10}"#.utf8)
let late = try snapshot(#","startedAt":1000,"revision":501,"working":[]"#, sequence: 501)
precondition(late.updatedBoard(app, at: date) == nil)
let earlier = try WidgetSnapshot(board: oldBoard, list: Data("old".utf8))
let foreground = try WidgetSnapshot(board: app, list: Data("current".utf8))
let interrupted = try WidgetSnapshot(board: late.updatedBoard(oldBoard, at: date)!, list: Data("late".utf8))
var records: [String:Data] = [:]
for snapshot in [earlier, foreground, interrupted] {
  records[snapshot.account("one")] = try PropertyListEncoder().encode(snapshot)
}
let newest = WidgetSnapshot.latest(Array(records.keys))["one"]!
let final = try PropertyListDecoder().decode(WidgetSnapshot.self, from: records[newest]!)
precondition(final.board == app && final.list == foreground.list)
precondition((try? PropertyListDecoder().decode(WidgetSnapshot.self, from: records[newest]!.dropLast())) == nil)

var failures = [String]()
var accounts = Set(["widgetPush.one", earlier.account("one"), "widgetPush.two", earlier.account("two")])
WidgetSnapshot.forget("one", accounts: {
  let listed = Array(accounts)
  // The extension finishes its publication just after the app lists the old revision.
  if accounts.contains("widgetPush.one") { accounts.insert(foreground.account("one")) }
  return listed
}, delete: { accounts.remove($0) })
if accounts != Set(["widgetPush.two", earlier.account("two")]) { failures.append("forget") }

let aged = try snapshot(#","working":[],"asOf":1200"#)
let agedBoard = try decoder.decode(Working.self, from: aged.updatedBoard(saved, at: date)!)
if agedBoard.asOf != 1200 || agedBoard.expires! > date { failures.append("age") }
let ahead = try snapshot(#","working":[],"asOf":12346000"#)
let clamped = try decoder.decode(Working.self, from: ahead.updatedBoard(saved, at: date)!)
precondition(clamped.confirmed == date && quiet.confirmed == nil)
WidgetSnapshot.forget(nil, accounts: { Array(accounts) }, delete: { accounts.remove($0) })
precondition(accounts.isEmpty)
let meter = try decoder.decode(ShownBlock.self, from: Data(#"{"type":"meter","steps":9000000}"#.utf8))
if case .meter(_, _, _, 12, _, _) = meter {} else { failures.append("steps") }
for columns in [-1, 0, 5, Int.max] {
  let grid = try decoder.decode(ShownBlock.self, from: Data(#"{"type":"grid","columns":\#(columns)}"#.utf8))
  if case .unknown = grid {} else { failures.append("columns") }
}
let large = try (Data(repeating: 1, count: 6 * 1024 * 1024) as NSData).compressed(using: .zlib)
if (try? Kept.inflate(large as Data)) != nil { failures.append("inflate") }
precondition(failures.isEmpty, failures.joined(separator: ", "))
