import Compression
import Foundation

/// Where a block is drawn: it decides how large its words are.
enum WidgetPlace: String {
  case small, medium, large, circular, rectangular, inline
  var staleSymbol: String? { locked ? "clock.badge.exclamationmark" : nil }
  var locked: Bool { self == .circular || self == .rectangular || self == .inline }
}

/// A widget as `showWidget` gives it (packages/core/src/widgets.ts): every path filled in, so this
/// only reads and draws. A block of a kind this build doesn't know draws nothing, and the rest stays.
struct ShownWidget: Codable {
  struct Moment: Codable {
    let at: Double
    let sizes: [String: ShownBlock]
  }
  let name: String
  let tint: String
  let fill: String
  let asOf: Double
  let staleAt: Double?
  let moments: [Moment]

  func preview(for size: String, at date: Date) -> ShownBlock? {
    let at = (date.timeIntervalSince1970 * 1000).rounded()
    return moments.last { $0.at <= at && $0.sizes[size] != nil }?.sizes[size]
      ?? moments.first { $0.sizes[size] != nil }?.sizes[size]
  }

  func timeline(for size: String, after date: Date) -> (dates: [Date], reload: Date?) {
    var reload: Date?
    var times = Set(moments.map(\.at))
    if let stale = staleAt { times.insert(stale) }
    let layouts = moments.compactMap { $0.sizes[size] }
    let now = date.timeIntervalSince1970 * 1000
    let spans = Set(layouts.flatMap(\.spans)).filter { $0.to > now }
    let steps = min(48, max(1, 100 / max(1, spans.count)))
    for span in spans {
      times.insert(span.to)
      for index in 1..<steps {
        let time = span.from + (span.to - span.from) * Double(index) / Double(steps)
        if time > now { times.insert(time) }
      }
    }
    if layouts.contains(where: \.changesAtMidnight) {
      let calendar = Calendar.current
      let today = calendar.startOfDay(for: date)
      for day in 1...14 {
        if let date = calendar.date(byAdding: .day, value: day, to: today) {
          times.insert(date.timeIntervalSince1970 * 1000)
          reload = date
        }
      }
    }
    let dates = times.sorted().filter { $0 > now }.map { Date(timeIntervalSince1970: $0 / 1000) }
    if steps < 48, let first = dates.first { reload = first }
    return (dates, reload)
  }
}

struct ShownPoint: Codable, Hashable {
  let label: String
  let value: Double
}

/// A meter that fills by itself from one time to another, in milliseconds.
struct MeterSpan: Codable, Hashable {
  let from: Double
  let to: Double

  func part(at moment: Date) -> Double {
    min(1, max(0, (moment.timeIntervalSince1970 * 1000 - from) / (to - from)))
  }
}

indirect enum ShownBlock: Codable {
  case stack(
    row: Bool, items: [ShownBlock], gap: String, align: String, card: Bool, list: Bool, leads: Bool)
  case grid(columns: Int, items: [ShownBlock], gap: String)
  case space
  case line
  case text(String, style: String, tone: String, lines: Int)
  case icon(symbol: String, tone: String, large: Bool)
  case meter(part: Double, span: MeterSpan?, ring: Bool, steps: Int, text: String?, tone: String)
  case chart(kind: String, points: [ShownPoint], tone: String, ends: Bool)
  case time(Date, show: String, style: String, tone: String)
  case button(String, say: String, symbol: String?)
  case unknown

  private enum Key: String, CodingKey {
    case type, items, gap, align, card, list, leads, columns, text, style, tone, lines, symbol, large, part, span
    case shape, steps, kind, points, ends, at, show, say
  }

  init(from decoder: Decoder) throws {
    let box = try decoder.container(keyedBy: Key.self)
    func word(_ key: Key, _ otherwise: String = "") -> String {
      (try? box.decode(String.self, forKey: key)) ?? otherwise
    }
    func yes(_ key: Key) -> Bool { (try? box.decode(Bool.self, forKey: key)) ?? false }
    let items = (try? box.decode([ShownBlock].self, forKey: .items)) ?? []
    switch word(.type) {
    case "column", "row":
      self = .stack(
        row: word(.type) == "row", items: items, gap: word(.gap, "small"),
        align: word(.align, "start"), card: yes(.card), list: yes(.list), leads: yes(.leads))
    case "grid":
      guard let columns = try? box.decode(Int.self, forKey: .columns), (1...4).contains(columns)
      else { self = .unknown; return }
      self = .grid(columns: columns, items: items, gap: word(.gap, "small"))
    case "space": self = .space
    case "line": self = .line
    case "text":
      self = .text(
        word(.text), style: word(.style, "body"), tone: word(.tone, "plain"),
        lines: (try? box.decode(Int.self, forKey: .lines)) ?? 1)
    case "icon":
      self = .icon(symbol: word(.symbol), tone: word(.tone, "tint"), large: yes(.large))
    case "meter":
      self = .meter(
        part: (try? box.decode(Double.self, forKey: .part)) ?? 0,
        span: try? box.decode(MeterSpan.self, forKey: .span), ring: word(.shape) == "ring",
        steps: min(12, max(1, (try? box.decode(Int.self, forKey: .steps)) ?? 1)),
        text: try? box.decode(String.self, forKey: .text), tone: word(.tone, "tint"))
    case "chart":
      self = .chart(
        kind: word(.kind, "line"),
        points: (try? box.decode([ShownPoint].self, forKey: .points)) ?? [],
        tone: word(.tone, "tint"), ends: yes(.ends))
    case "time":
      self = .time(
        Date(timeIntervalSince1970: ((try? box.decode(Double.self, forKey: .at)) ?? 0) / 1000),
        show: word(.show, "left"), style: word(.style, "body"), tone: word(.tone, "plain"))
    case "button":
      self = .button(
        word(.text), say: word(.say), symbol: try? box.decode(String.self, forKey: .symbol))
    default: self = .unknown
    }
  }

  func encode(to encoder: Encoder) throws {}
}

private extension ShownBlock {
  /// The times its meters fill between: a timeline needs an entry at each step of them.
  var spans: [MeterSpan] {
    switch self {
    case .meter(_, let span, _, _, _, _): return span.map { [$0] } ?? []
    case .stack(_, let items, _, _, _, _, _), .grid(_, let items, _): return items.flatMap(\.spans)
    default: return []
    }
  }

  var changesAtMidnight: Bool {
    switch self {
    case .time(_, let show, _, _): show == "day" || show == "days"
    case .stack(_, let items, _, _, _, _, _), .grid(_, let items, _):
      items.contains(where: \.changesAtMidnight)
    default: false
    }
  }
}

struct Kept: Decodable {
  static func inflate(_ data: Data) throws -> Data {
    // Four MiB of widgets plus room for the working list and envelope.
    var result = Data()
    let filter = try OutputFilter(.decompress, using: .zlib) { chunk in
      guard let chunk else { return }
      guard result.count + chunk.count <= 5 * 1024 * 1024 else { throw CocoaError(.fileReadTooLarge) }
      result.append(chunk)
    }
    try filter.write(data)
    try filter.finalize()
    return result
  }

  static func envelopes(_ body: Data) -> [String] {
    // The sender keeps up to four computers, each with 64 KiB of base64url text.
    guard body.count <= 4 * 66000,
      let reply = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
      let sealed = reply["sealed"] as? [Any], sealed.count <= 4
    else { return [] }
    return sealed.compactMap { $0 as? String }.filter { $0.utf8.count <= 65536 }
  }

  struct List: Decodable {
    let engineId: String?
    let startedAt: Int?
    let revision: Int?
    let asOf: Double?
    let sequence: Int?
    let widgets: [Kept]
    let working: [Working.Item]?

    func updatedBoard(_ data: Data?, at date: Date) -> Data? {
      guard let working, let sequence, let data,
        var board = try? JSONDecoder().decode(Working.self, from: data)
      else { return nil }
      let next = (startedAt ?? 0, revision ?? sequence)
      let previous = (board.startedAt ?? 0, board.revision ?? board.sequence ?? 0)
      if next < previous || (next == previous && board.revision != nil) { return nil }
      board.revision = revision
      board.startedAt = startedAt
      board.sequence = sequence
      board.items = working
      board.asOf = asOf.map { min($0, date.timeIntervalSince1970 * 1000) }
      return try? JSONEncoder().encode(board)
    }
  }
  let id, botId, taskId: String
  let appId: String?
  let widget: ShownWidget
}

struct Working: Codable {
  struct Item: Codable {
    enum State: String, Codable { case working, needsYou }
    let botId, taskId, turnId: String
    let state: State
    let since: Double
  }

  var startedAt: Int?
  var revision: Int?
  var sequence: Int?
  var asOf: Double?
  var names: [String: String] = [:]
  var tasks: [String: String] = [:]
  var owners: [String: String] = [:]
  var idle: String?
  var items: [Item] = []

  var expires: Date? { confirmed?.addingTimeInterval(3600) }

  var confirmed: Date? {
    asOf.map { Date(timeIntervalSince1970: $0 / 1000) }
  }
}

#if canImport(ClawtrateBriefs)
import ClawtrateBriefs
#endif

// App and extension run in separate processes. A writer publishes one complete item at its
// own revision and can only remove older revisions, even if it resumes after another writer.
struct WidgetSnapshot: Codable {
  // Without a background, accented mode still identifies a Home Screen widget on iPhone.
  static func showsWords(on place: WidgetPlace? = nil, background: Bool = false, accented: Bool = false,
    read: (String) -> Data?) -> Bool {
    ((background || accented) && place?.locked == false) || read("widgetWords") == Data([1])
  }

  static func saveWords(_ on: Bool, write: (String, Data) throws -> Void,
    read: (String) -> Data?, delete: (String) -> Void) -> Bool {
    let choice = Data([on ? 1 : 0])
    let previous = read("widgetWords")
    do { try write("widgetWords", choice) } catch { return false }
    if read("widgetWords") == choice { return true }
    if let previous, (try? write("widgetWords", previous)) != nil { return false }
    delete("widgetWords")
    return false
  }

  let board, list: Data
  private let version: String

  init(board: Data, list: Data) throws {
    let working = try JSONDecoder().decode(Working.self, from: board)
    self.board = board
    self.list = list
    version = String(format: "%016lld.%016lld", working.startedAt ?? 0, working.revision ?? working.sequence ?? 0)
  }

  func account(_ engine: String) -> String { "snapshot.\(version).\(engine)" }

  static func engine(_ account: String) -> String? {
    guard account.hasPrefix("snapshot.") else { return nil }
    let parts = account.split(separator: ".", maxSplits: 3)
    return parts.count == 4 ? String(parts[3]) : nil
  }

  static func latest(_ accounts: [String]) -> [String: String] {
    var result = [String: String]()
    for account in accounts {
      if let id = engine(account) { result[id] = max(account, result[id] ?? "") }
    }
    return result
  }

  static func forget(_ engineId: String?, accounts: () -> [String], delete: (String) -> Void) {
    // Invalidate refreshes before listing snapshots. A later publication checks again.
    if let engineId { delete("widgetPush.\(engineId)") }
    else {
      for key in accounts() where key.hasPrefix("widgetPush.") { delete(key) }
    }
    for account in accounts() {
      if let id = engine(account) {
        if engineId == nil || engineId == id { delete(account) }
      } else if ["widgets", "working", "widgetSeen"].contains(where: { key in
        engineId.map { account == "\(key).\($0)" } ?? account.hasPrefix("\(key).")
      }) || account.hasPrefix(engineId.map { "face.\($0)." } ?? "face.") {
        delete(account)
      }
    }
  }

  #if os(iOS)
  static func read(_ engine: String) -> WidgetSnapshot? {
    // A newer snapshot can retire the selected one during the read.
    for _ in 0..<2 {
      guard let key = latest(BriefKeychain.accounts())[engine] else { return nil }
      if let data = BriefKeychain.read(key) {
        return try? PropertyListDecoder().decode(Self.self, from: data)
      }
    }
    return nil
  }

  func publish(_ id: String) throws {
    let key = account(id)
    if let old = Self.latest(BriefKeychain.accounts())[id], old >= key { return }
    try BriefKeychain.write(key, PropertyListEncoder().encode(self))
    let accounts = BriefKeychain.accounts()
    if let newest = Self.latest(accounts)[id] {
      for old in accounts where old < newest && Self.engine(old) == id { BriefKeychain.delete(old) }
    }
  }
  #endif
}
