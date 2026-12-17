import ClawtrateKit
import Foundation
import Observation

/// A `Core` on sample data, for previews and the interface checks: four bots, a task of 500
/// messages, and a reply that streams in word by word until it ends or Stop is pressed.
@Observable @MainActor
final class StandInCore: Core {
  private(set) var connection: Connection
  private(set) var bots: [BotRow] = []
  private(set) var chat: ChatModel?

  @ObservationIgnored private var tasks: [String: [TaskRow]] = [:]
  @ObservationIgnored private var items: [String: [ChatItem]] = [:]
  @ObservationIgnored private var streams: [String: Task<Void, Never>] = [:]
  @ObservationIgnored private var opening: Task<Void, Never>?
  @ObservationIgnored private var made = 0

  static let longTask = "juniper-release"

  init(paired: Bool) {
    connection = paired ? .connected(machine: "Studio Mac") : .unpaired
    for (bot, rows) in Sample.tasks {
      tasks[bot.id] = rows
      for row in rows { items[row.id] = Sample.items(for: row) }
    }
    publishBots()
  }

  func pair(code: String) async throws {
    let code = code.trimmingCharacters(in: .whitespacesAndNewlines)
    try? await Task.sleep(for: .milliseconds(300))
    guard code.count >= 6 else {
      throw Refused()
    }
    connection = .connected(machine: "Studio Mac")
  }

  func open(taskKey: String) {
    // Back to the task already on screen: its messages are current, so nothing reloads.
    if chat?.taskKey == taskKey, chat?.loading == false { return }
    guard let row = row(taskKey) else { return chat = nil }
    let bot = Sample.bots.first { $0.id == row.botId }?.name ?? ""
    chat = ChatModel(
      taskKey: taskKey, botName: bot, title: row.title, items: [], running: row.working,
      loading: true)
    if row.unread { update(taskKey) { $0.unread = false } }
    // The engine takes a moment to send a task's messages; the screen shows the preview meanwhile.
    opening?.cancel()
    opening = Task {
      try? await Task.sleep(for: .milliseconds(120))
      guard !Task.isCancelled else { return }
      publishChat(taskKey, loading: false)
    }
  }

  func send(_ text: String, to taskKey: String) async throws {
    let words = Sample.streamed.split(separator: " ")
    made += 1
    let reply = "\(taskKey)-reply-\(made)"
    items[taskKey, default: []].append(
      ChatItem(id: "\(taskKey)-sent-\(made)", kind: .sent, text: text, time: "now", streaming: false))
    items[taskKey]?.append(ChatItem(id: reply, kind: .reply, text: "", time: nil, streaming: true))
    update(taskKey) {
      $0.working = true
      $0.preview = text
      $0.time = "now"
    }
    publishChat(taskKey)
    streams[taskKey] = Task {
      for count in 1...words.count {
        try? await Task.sleep(for: .milliseconds(45))
        guard !Task.isCancelled else { return }
        setReply(taskKey, reply, words.prefix(count).joined(separator: " "), streaming: count < words.count)
      }
      finish(taskKey)
    }
  }

  func stop(taskKey: String) async throws {
    guard let stream = streams[taskKey] else { return }
    stream.cancel()
    if let reply = items[taskKey]?.last, reply.streaming {
      setReply(taskKey, reply.id, reply.text, streaming: false)
    }
    items[taskKey]?.append(
      ChatItem(id: "\(taskKey)-stop-\(made)", kind: .notice, text: "You stopped this run.", time: nil, streaming: false))
    finish(taskKey)
  }

  func newTask(botId: String) async throws -> String {
    made += 1
    let key = "\(botId)-new-\(made)"
    tasks[botId]?.insert(
      TaskRow(
        id: key, botId: botId, title: "New task", preview: nil, time: "now", working: false,
        unread: false, isMain: false),
      at: 1)
    items[key] = []
    publishBots()
    return key
  }

  private func setReply(_ taskKey: String, _ id: String, _ text: String, streaming: Bool) {
    guard let index = items[taskKey]?.firstIndex(where: { $0.id == id }) else { return }
    items[taskKey]?[index] = ChatItem(id: id, kind: .reply, text: text, time: streaming ? nil : "now", streaming: streaming)
    publishChat(taskKey)
  }

  private func finish(_ taskKey: String) {
    streams[taskKey] = nil
    update(taskKey) {
      $0.working = false
      $0.preview = self.items[taskKey]?.last { $0.kind == .reply }?.text
    }
    publishChat(taskKey)
  }

  private func publishChat(_ taskKey: String, loading: Bool? = nil) {
    guard let current = chat, current.taskKey == taskKey else { return }
    chat = ChatModel(
      taskKey: taskKey, botName: current.botName, title: current.title, items: items[taskKey] ?? [],
      running: streams[taskKey] != nil, loading: loading ?? current.loading)
  }

  private func row(_ taskKey: String) -> TaskRow? {
    tasks.values.lazy.flatMap { $0 }.first { $0.id == taskKey }
  }

  private func update(_ taskKey: String, _ change: (inout Sample.Mutable) -> Void) {
    guard let row = row(taskKey), let index = tasks[row.botId]?.firstIndex(of: row) else { return }
    var mutable = Sample.Mutable(row)
    change(&mutable)
    tasks[row.botId]?[index] = mutable.row
    publishBots()
  }

  private func publishBots() {
    bots = Sample.bots.map { bot in
      let rows = tasks[bot.id] ?? []
      return BotRow(
        id: bot.id, name: bot.name, job: bot.job, time: rows.first?.time,
        working: rows.contains(where: \.working), unread: rows.contains(where: \.unread), tasks: rows)
    }
  }
}

private struct Refused: LocalizedError {
  var errorDescription: String? { "That isn't a setup code Clawtrate can use." }
}

private enum Sample {
  struct Bot {
    let id: String
    let name: String
    let job: String
  }

  /// A `TaskRow`'s changing parts, since the seam's rows are immutable.
  struct Mutable {
    var base: TaskRow
    var preview: String?
    var time: String?
    var working: Bool
    var unread: Bool

    init(_ row: TaskRow) {
      base = row
      preview = row.preview
      time = row.time
      working = row.working
      unread = row.unread
    }

    var row: TaskRow {
      TaskRow(
        id: base.id, botId: base.botId, title: base.title, preview: preview, time: time,
        working: working, unread: unread, isMain: base.isMain)
    }
  }

  static let bots = [
    Bot(id: "juniper", name: "Juniper", job: "Keeps the release on track"),
    Bot(id: "atlas", name: "Atlas", job: "Reads papers and sums them up"),
    Bot(id: "pip", name: "Pip", job: "Runs the house"),
    Bot(id: "ledger", name: "Ledger", job: "Watches the budget"),
  ]

  static let tasks: [(Bot, [TaskRow])] = bots.map { bot in
    let titles: [String: [(String, String?, String, Bool, Bool)]] = [
      "juniper": [
        ("Juniper", "The build is green. I'll watch the nightly.", "2m", false, false),
        ("Release notes", "That's everything up to today.", "9m", false, false),
        ("Flaky check on the Duo", "Found it: the check waited on the wrong window.", "Tue", false, false),
        ("Plan the beta", nil, "Mon", false, false),
      ],
      "atlas": [
        ("Atlas", "Reading the third paper now.", "now", true, false),
        ("Battery chemistry survey", "Five papers, two worth your time.", "1h", false, true),
        ("Questions for Friday", "Here are six questions, sharpest first.", "Sun", false, false),
      ],
      "pip": [
        ("Pip", "The heating is back on its schedule.", "18m", false, true),
        ("Groceries", "Oat milk is on the list.", "Wed", false, false),
        ("Plumber visit", "Booked for Thursday at 10.", "Wed", false, false),
      ],
      "ledger": [
        ("Ledger", "December is 4% under budget so far.", "3h", false, false),
        ("Subscriptions audit", "Three you haven't opened since summer.", "Fri", false, false),
      ],
    ]
    let rows = (titles[bot.id] ?? []).enumerated().map { index, task in
      TaskRow(
        id: index == 0 ? "\(bot.id)-main" : index == 1 && bot.id == "juniper" ? StandInCore.longTask : "\(bot.id)-\(index)",
        botId: bot.id, title: task.0, preview: task.1, time: task.2, working: task.3,
        unread: task.4, isMain: index == 0)
    }
    return (bot, rows)
  }

  static func items(for row: TaskRow) -> [ChatItem] {
    if row.id == StandInCore.longTask { return long(row.id) }
    guard let preview = row.preview else { return [] }
    return [
      ChatItem(id: "\(row.id)-1", kind: .sent, text: "How is it going?", time: row.time, streaming: false),
      ChatItem(id: "\(row.id)-2", kind: .actions, text: "Read 3 files and ran 1 command", time: nil, streaming: false),
      ChatItem(id: "\(row.id)-3", kind: .reply, text: preview, time: row.time, streaming: false),
    ]
  }

  /// 500 messages: questions, short answers, and every few turns a long reply with a code block
  /// and a table, ending on a short reply the checks look for.
  private static func long(_ key: String) -> [ChatItem] {
    (0..<500).map { index in
      let turn = index / 2 + 1
      let id = "\(key)-\(index)"
      if index == 499 {
        return ChatItem(id: id, kind: .reply, text: "That's everything up to today.", time: "9m", streaming: false)
      }
      if index.isMultiple(of: 2) {
        return ChatItem(id: id, kind: .sent, text: asks[turn % asks.count] + " (\(turn))", time: nil, streaming: false)
      }
      let text = turn.isMultiple(of: 5) ? report(turn) : answers[turn % answers.count]
      return ChatItem(id: id, kind: .reply, text: text, time: nil, streaming: false)
    }
  }

  private static let asks = [
    "What changed since yesterday?",
    "Anything blocking the beta?",
    "Summarise the open pull requests.",
    "Which checks are slow?",
  ]

  private static let answers = [
    "Two fixes landed: the **Duo split** keeps its list, and Stop no longer restarts a run after a reconnect.",
    "Nothing blocking. The *nightly* passed and the only open question is the icon.",
    "Three are open. One needs a review, one waits on CI, and one is a draft.",
    "The Simulator checks take the longest, about 30 minutes each. The unit tests take under two.",
  ]

  private static func report(_ turn: Int) -> String {
    """
    ## Week \(turn) report

    Here is where things stand. The engine's record kept every turn, and the **iPhone** checks passed \
    on both postures. A few details worth a look:

    - The streaming reply now grows in place.
    - Opening a long task lands on its newest message.
    - Swiping down closes the keyboard.

    ```swift
    func open(taskKey: String) {
        core.open(taskKey: taskKey)
        // The transcript anchors at its end, so a long task opens on its newest message.
        position = ScrollPosition(edge: .bottom)
    }
    ```

    | Check | Before | After | Notes |
    | --- | --- | --- | --- |
    | Open 500 messages | 840 ms | 120 ms | Lazy rows, measured on the Simulator |
    | Send to first word | 300 ms | 45 ms | Streams from the core |
    | Keyboard close | jumps | stays | Interactive dismissal |

    That's the summary for week \(turn).
    """
  }

  static let streamed =
    "Here is a plan for your week. On Monday, clear the review queue and answer the two open questions on the beta. On Tuesday, pair with the team on the Duo split and record a film of each move. On Wednesday, write the release notes and check the timings on a slow phone. On Thursday, run the whole check suite and fix whatever is flaky. On Friday, ship the test build and ask three people to try it on their own phones. Leave the afternoon free for anything that came up."
}
