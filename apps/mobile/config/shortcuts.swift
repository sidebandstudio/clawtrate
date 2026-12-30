import AppIntents
internal import ClawtrateShortcuts

struct ShortcutBot: AppEntity, Codable {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Bot"
  static let defaultQuery = BotQuery()

  let engineId: String
  let botId: String
  let name: String
  let computer: String?

  var id: String { "\(engineId)/\(botId)" }
  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(name)", subtitle: computer.map { "\($0)" })
  }
}

struct BotQuery: EntityStringQuery {
  func suggestedEntities() throws -> [ShortcutBot] {
    try JSONDecoder().decode([ShortcutBot].self, from: Data(ClawtrateShortcutsModule.readBots().utf8))
  }

  func entities(matching string: String) throws -> [ShortcutBot] {
    try suggestedEntities().filter { $0.name.localizedCaseInsensitiveContains(string) }
  }

  func entities(for identifiers: [String]) throws -> [ShortcutBot] {
    let bots = try suggestedEntities()
    return identifiers.compactMap { id in
      if let found = bots.first(where: { $0.id == id }) { return found }
      // A saved shortcut still needs to open the app to explain a missing bot.
      let pair = id.split(separator: "/", maxSplits: 1)
      guard pair.count == 2 else { return nil }
      return ShortcutBot(engineId: String(pair[0]), botId: String(pair[1]),
                         name: "Unavailable bot", computer: nil)
    }
  }
}

struct WriteToBot: AppIntent {
  static let title: LocalizedStringResource = "Write to a bot"
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  @Parameter(title: "Bot") var bot: ShortcutBot
  @Parameter(title: "Text") var text: String?

  static var parameterSummary: some ParameterSummary {
    Summary("Write \(\.$text) to \(\.$bot)")
  }

  @MainActor func perform() async throws -> some IntentResult {
    ClawtrateShortcutsModule.open(engineId: bot.engineId, botId: bot.botId, text: text ?? "")
    return .result()
  }
}

struct OpenBot: AppIntent {
  static let title: LocalizedStringResource = "Open a bot"
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  @Parameter(title: "Bot") var bot: ShortcutBot

  static var parameterSummary: some ParameterSummary { Summary("Open \(\.$bot)") }

  @MainActor func perform() async throws -> some IntentResult {
    ClawtrateShortcutsModule.open(engineId: bot.engineId, botId: bot.botId, text: nil)
    return .result()
  }
}

struct BotShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(intent: WriteToBot(), phrases: [
      "Write to a bot in \(.applicationName)",
      "Write to \(\.$bot) in \(.applicationName)",
    ], shortTitle: "Write to a bot", systemImageName: "square.and.pencil")
    AppShortcut(intent: OpenBot(), phrases: [
      "Open a bot in \(.applicationName)",
      "Open \(\.$bot) in \(.applicationName)",
    ], shortTitle: "Open a bot", systemImageName: "bubble.left")
  }
}
