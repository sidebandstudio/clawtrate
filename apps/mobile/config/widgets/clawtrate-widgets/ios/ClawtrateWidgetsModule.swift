import ActivityKit
import ClawtrateBriefs
import ExpoModulesCore
import WidgetKit

private typealias Run = Activity<BotActivity>

public final class ClawtrateWidgetsModule: Module {
  private var observers: [Task<Void, Never>] = []

  public func definition() -> ModuleDefinition {
    Name("ClawtrateWidgets")
    Events("activityTokens")

    // shortcut: one keychain item per engine for text, move to an App Group for pictures.
    AsyncFunction("keep") { (engineId: String, json: String) throws in
      try BriefKeychain.write("widgets.\(engineId)", Data(json.utf8))
    }

    AsyncFunction("working") { (engineId: String, json: String) throws in
      try BriefKeychain.write("working.\(engineId)", Data(json.utf8))
    }

    AsyncFunction("forget") { (engineId: String?) async in
      if let engineId {
        BriefKeychain.delete("widgets.\(engineId)")
        BriefKeychain.delete("working.\(engineId)")
      } else {
        for account in BriefKeychain.accounts()
          where account.hasPrefix("widgets.") || account.hasPrefix("working.") {
          BriefKeychain.delete(account)
        }
      }
      WidgetCenter.shared.reloadAllTimelines()
      for run in Run.activities where engineId == nil || run.attributes.engineId == engineId {
        await run.end(nil, dismissalPolicy: .immediate)
      }
    }

    AsyncFunction("reload") { WidgetCenter.shared.reloadAllTimelines() }

    // A run may have finished while the app was closed.
    Function("activities") { (engineId: String) -> [[String: Any]] in
      Run.activities.filter { $0.attributes.engineId == engineId }.map {
        ["botId": $0.attributes.botId, "taskId": $0.attributes.taskId,
          "state": $0.content.state.state.rawValue, "since": $0.content.state.since]
      }
    }

    AsyncFunction("activity") { (engineId: String, botId: String, taskId: String, state: String, since: Double) async throws in
      guard #available(iOS 17, *), let state = BotActivity.State(rawValue: state) else { return }
      let attributes = BotActivity(engineId: engineId, botId: botId, taskId: taskId)
      let content = ActivityContent<BotActivity.ContentState>(state: .init(state: state, since: since), staleDate: nil)
      let run = Run.activities.first { $0.attributes == attributes }
      if state == .working || state == .needsYou {
        if let run {
          await run.update(content)
        } else if ActivityAuthorizationInfo().areActivitiesEnabled {
          _ = try Run.request(attributes: attributes, content: content, pushType: .token)
        }
      } else {
        await run?.end(content, dismissalPolicy: .after(Date().addingTimeInterval(30)))
      }
    }

    OnStartObserving {
      if #available(iOS 17.2, *) {
        self.observers.append(Task { [weak self] in
          for await token in Run.pushToStartTokenUpdates {
            self?.token(token)
          }
        })
      }
      self.observers.append(Task { [weak self] in
        await withTaskGroup(of: Void.self) { group in
          var seen = Set<String>()
          for await run in Run.activityUpdates where seen.insert(run.id).inserted {
            group.addTask { [weak self] in
              for await token in run.pushTokenUpdates {
                self?.token(token, run: run)
              }
            }
          }
        }
      })
    }
    OnStopObserving {
      self.observers.forEach { $0.cancel() }
      self.observers.removeAll()
    }
  }

  private func token(_ data: Data, run: Run? = nil) {
    var event = ["apnsToken": data.map { String(format: "%02x", $0) }.joined()]
    if let attributes = run?.attributes {
      event["engineId"] = attributes.engineId
      event["botId"] = attributes.botId
      event["taskId"] = attributes.taskId
    }
    sendEvent("activityTokens", event)
  }
}
