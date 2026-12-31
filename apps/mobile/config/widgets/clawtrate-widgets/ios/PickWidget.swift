import AppIntents
import WidgetKit
#if canImport(ClawtrateBriefs)
import ClawtrateBriefs
#endif

extension Kept {
  static func all(for ids: [String]? = nil) -> [Choice] {
    let engines = WidgetSnapshot.latest(BriefKeychain.accounts()).keys.sorted()
    return engines.flatMap { engineId -> [Choice] in
      guard ids?.contains(where: { $0.hasPrefix(engineId + "/") }) != false,
        let data = WidgetSnapshot.read(engineId)?.list,
        let list = try? JSONDecoder().decode(List.self, from: data)
      else { return [] }
      return list.widgets.map {
        Choice(id: "\(engineId)/\($0.id)", name: $0.widget.name, appId: $0.appId,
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
  let appId: String?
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
    Kept.all(for: identifiers).filter { identifiers.contains($0.id) }
  }
  func suggestedEntities() async throws -> [Choice] { Kept.all() }
}

@available(iOS 17, *)
struct PickWidget: WidgetConfigurationIntent {
  static var title: LocalizedStringResource = "A bot’s widget"
  @Parameter(title: "Widget") var choice: Choice?
}
