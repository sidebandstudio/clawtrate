import AppIntents
import WidgetKit
#if canImport(ClawtrateBriefs)
import ClawtrateBriefs
#endif

struct Kept: Decodable {
  struct List: Decodable {
    let engineId: String?
    let widgets: [Kept]
  }
  let id, botId, taskId: String
  let widget: ShownWidget

  static func all() -> [Choice] {
    BriefKeychain.accounts().filter { $0.hasPrefix("widgets.") }.flatMap { account -> [Choice] in
      guard let data = BriefKeychain.read(account),
        let list = try? JSONDecoder().decode(List.self, from: data)
      else { return [] }
      let engineId = String(account.dropFirst("widgets.".count))
      return list.widgets.map {
        Choice(id: "\(engineId)/\($0.id)", name: $0.widget.name,
          task: BotActivity(engineId: engineId, botId: $0.botId, taskId: $0.taskId, turnId: ""), widget: $0.widget)
      }
    }
  }
}

struct Choice: AppEntity {
  static var typeDisplayRepresentation: TypeDisplayRepresentation = "Widget"
  static var defaultQuery = Choices()
  let id: String
  let name: String
  let task: BotActivity
  let widget: ShownWidget
  var displayRepresentation: DisplayRepresentation {
    #if canImport(ClawtrateBriefs)
    DisplayRepresentation(title: "\(name)")
    #else
    DisplayRepresentation(title: "\(name)", subtitle: "\(task.name)")
    #endif
  }
}

struct Choices: EntityQuery {
  func entities(for identifiers: [String]) async throws -> [Choice] {
    Kept.all().filter { identifiers.contains($0.id) }
  }
  func suggestedEntities() async throws -> [Choice] { Kept.all() }
}

@available(iOS 17, *)
struct PickWidget: WidgetConfigurationIntent {
  static var title: LocalizedStringResource = "A bot’s widget"
  @Parameter(title: "Widget") var choice: Choice?
}
