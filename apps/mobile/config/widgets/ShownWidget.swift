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
    var steps = Set<Double>()
    for span in Set(layouts.flatMap(\.spans)) where span.to > now {
      for index in 1...48 {
        let time = span.from + (span.to - span.from) * Double(index) / 48
        if time > now { steps.insert(time) }
      }
    }
    times.formUnion(steps.sorted().prefix(100))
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
      self = .grid(
        columns: (try? box.decode(Int.self, forKey: .columns)) ?? 2, items: items,
        gap: word(.gap, "small"))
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
        steps: (try? box.decode(Int.self, forKey: .steps)) ?? 1, text: try? box.decode(String.self, forKey: .text), tone: word(.tone, "tint"))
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
    try (data as NSData).decompressed(using: .zlib) as Data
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
    let startedAt: Double?
    let sequence: Int?
    let widgets: [Kept]
    let working: [Working.Item]?

    func updatedBoard(_ data: Data?, at date: Date) -> Data? {
      guard let working, let sequence, let data,
        var board = try? JSONDecoder().decode(Working.self, from: data)
      else { return nil }
      // A restored engine can start with a shorter record than the phone has seen.
      if let old = board.startedAt, (startedAt ?? 0) < old { return nil }
      if sequence < (board.sequence ?? 0), (startedAt ?? 0) <= (board.startedAt ?? board.asOf ?? 0) { return nil }
      board.startedAt = startedAt
      board.sequence = sequence
      board.items = working
      board.asOf = date.timeIntervalSince1970 * 1000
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

  var startedAt: Double?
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
