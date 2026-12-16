// What the interface reads. The TypeScript core works these out, words and times included, and
// hands them over as JSON, so the iPhone says what the Mac and the web preview say.

public struct TaskRow: Identifiable, Codable, Hashable, Sendable {
  /// The task's key on the engine.
  public let id: String
  public let botId: String
  public let title: String
  public let preview: String?
  /// Already in words, such as "2m" or "Tue".
  public let time: String?
  public let working: Bool
  public let unread: Bool
  public let isMain: Bool

  public init(
    id: String, botId: String, title: String, preview: String?, time: String?, working: Bool,
    unread: Bool, isMain: Bool
  ) {
    self.id = id
    self.botId = botId
    self.title = title
    self.preview = preview
    self.time = time
    self.working = working
    self.unread = unread
    self.isMain = isMain
  }
}

public struct BotRow: Identifiable, Codable, Hashable, Sendable {
  public let id: String
  public let name: String
  public let job: String?
  public let time: String?
  public let working: Bool
  public let unread: Bool
  /// Main first, then the others by latest activity.
  public let tasks: [TaskRow]

  public init(
    id: String, name: String, job: String?, time: String?, working: Bool, unread: Bool,
    tasks: [TaskRow]
  ) {
    self.id = id
    self.name = name
    self.job = job
    self.time = time
    self.working = working
    self.unread = unread
    self.tasks = tasks
  }
}

public struct ChatItem: Identifiable, Codable, Hashable, Sendable {
  public enum Kind: String, Codable, Sendable {
    /// The person's message.
    case sent
    /// The bot's words, as Markdown.
    case reply
    /// A run's actions, in one line of plain words.
    case actions
    /// A line from the app or the engine, such as a stop or a failure.
    case notice
  }

  /// Stable across updates, so a streaming reply keeps its place.
  public let id: String
  public let kind: Kind
  public let text: String
  public let time: String?
  /// The reply is still arriving.
  public let streaming: Bool

  public init(id: String, kind: Kind, text: String, time: String?, streaming: Bool) {
    self.id = id
    self.kind = kind
    self.text = text
    self.time = time
    self.streaming = streaming
  }
}

public struct ChatModel: Codable, Hashable, Sendable {
  public let taskKey: String
  public let botName: String
  public let title: String
  /// Oldest first.
  public let items: [ChatItem]
  /// A run is under way, so Stop is offered.
  public let running: Bool
  /// The engine hasn't sent the task's messages yet. The preview and title are still known.
  public let loading: Bool

  public init(
    taskKey: String, botName: String, title: String, items: [ChatItem], running: Bool,
    loading: Bool
  ) {
    self.taskKey = taskKey
    self.botName = botName
    self.title = title
    self.items = items
    self.running = running
    self.loading = loading
  }
}

public enum Connection: Codable, Hashable, Sendable {
  /// No engine joined yet: the pairing screen.
  case unpaired
  case connecting
  /// The machine's name, in words.
  case connected(machine: String)
  /// A retry is scheduled or under way.
  case reconnecting
  /// Already in words, with what to do next.
  case failed(String)
}
