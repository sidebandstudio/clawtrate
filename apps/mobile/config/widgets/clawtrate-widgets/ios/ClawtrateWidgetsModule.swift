import ActivityKit
import ClawtrateBriefs
import ExpoModulesCore
import WidgetKit
import os

private typealias Run = Activity<BotActivity>

public final class ClawtrateWidgetsModule: Module {
  private var observers: [Task<Void, Never>] = []

  public func definition() -> ModuleDefinition {
    Name("ClawtrateWidgets")
    Events("activityTokens")

    View(WidgetPreview.self) {
      Prop("json") { (view: WidgetPreview, json: String) in
        view.widget = try? JSONDecoder().decode(ShownWidget.self, from: Data(json.utf8))
      }
      Prop("size") { (view: WidgetPreview, size: String) in view.place = WidgetPlace(rawValue: size) }
      Prop("points") { (view: WidgetPreview, points: [Double]) in
        if points.count == 2 { view.points = CGSize(width: points[0], height: points[1]) }
      }
      Prop("dark") { (view: WidgetPreview, dark: Bool) in view.dark = dark }
      OnViewDidUpdateProps { (view: WidgetPreview) in view.show() }
    }

    AsyncFunction("placed") { (promise: Promise) in
      guard #available(iOS 17, *) else { return promise.resolve([String]()) }
      WidgetCenter.shared.getCurrentConfigurations { result in
        let ids = (try? result.get())?.compactMap {
          $0.widgetConfigurationIntent(of: PickWidget.self)?.choice?.id
        }
        promise.resolve(ids ?? [])
      }
    }

    AsyncFunction("publish") { (engineId: String, board: String, list: String) throws in
      try WidgetSnapshot(board: Data(board.utf8), list: Data(list.utf8)).publish(engineId)
    }

    AsyncFunction("faces") { (engineId: String, keep: [String], changed: [String: String]) throws in
      let prefix = "face.\(engineId)."
      let kept = Set(keep.map { prefix + $0 })
      for account in BriefKeychain.accounts() where account.hasPrefix(prefix) && !kept.contains(account) {
        BriefKeychain.delete(account)
      }
      for (bot, scene) in changed {
        let data = Data(scene.utf8)
        if BriefKeychain.read(prefix + bot) != data { try BriefKeychain.write(prefix + bot, data) }
      }
    }

    Function("showWords") { (on: Bool) -> Bool in
      guard WidgetSnapshot.saveWords(on, write: BriefKeychain.write, read: BriefKeychain.read,
        delete: BriefKeychain.delete)
      else { return false }
      WidgetCenter.shared.reloadAllTimelines()
      Task {
        for run in Run.activities {
          if run.activityState != .ended {
            let content = run.content
            var state = content.state
            state.showWords = on
            await run.update(ActivityContent(state: state, staleDate: content.staleDate,
              relevanceScore: content.relevanceScore))
          }
          // An ended banner can still be visible, but can no longer be redrawn.
          if !on && run.activityState == .ended { await run.end(nil, dismissalPolicy: .immediate) }
        }
      }
      return true
    }

    AsyncFunction("widgetToken") { () async -> String? in
      guard #available(iOS 26, *), let data = await WidgetCenter.shared.currentPushInfo?.token
        ?? BriefKeychain.read("widgetToken") else { return nil }
      return data.map { String(format: "%02x", $0) }.joined()
    }

    AsyncFunction("widgetPush") { (engineId: String, json: String?) throws in
      let account = "widgetPush.\(engineId)"
      if let json { try BriefKeychain.write(account, Data(json.utf8)) }
      else { BriefKeychain.delete(account) }
    }

    Function("storedEngines") { () -> [String] in
      let ids = BriefKeychain.accounts().compactMap { account -> String? in
        if let engine = WidgetSnapshot.engine(account) { return engine }
        let parts = account.split(separator: ".", maxSplits: 1)
        guard parts.count == 2, ["widgets", "working", "widgetPush", "widgetSeen"].contains(String(parts[0]))
        else { return nil }
        return String(parts[1])
      }
      return Array(Set(ids))
    }

    AsyncFunction("forget") { (engineId: String?) async in
      WidgetSnapshot.forget(engineId, accounts: BriefKeychain.accounts, delete: BriefKeychain.delete)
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
          "turnId": $0.attributes.turnId, "state": $0.content.state.state.rawValue, "since": $0.content.state.since]
      }
    }

    AsyncFunction("activity") { (engineId: String, botId: String, taskId: String, turnId: String, state: String, since: Double, mayStart: Bool) async throws -> Bool in
      guard #available(iOS 17, *), let shown = RunState(rawValue: state == "replaced" ? "stopped" : state) else { return false }
      let attributes = BotActivity(engineId: engineId, botId: botId, taskId: taskId, turnId: turnId)
      let content = ActivityContent<BotActivity.ContentState>(state: .init(state: shown, since: since), staleDate: Date().addingTimeInterval(3600))
      // Older engines only identify a running task.
      let run = Run.activities.first {
        $0.attributes.engineId == engineId && $0.attributes.turnId == turnId &&
          (!turnId.isEmpty || $0.attributes.taskId == taskId)
      }
      if shown == .working || shown == .needsYou {
        if let run {
          await run.update(content)
        } else {
          guard mayStart, ActivityAuthorizationInfo().areActivitiesEnabled else { return false }
          let old = Run.activities.filter {
            $0.attributes.engineId == engineId && $0.attributes.taskId == taskId
          }
          _ = try Run.request(attributes: attributes, content: content, pushType: .token)
          // An ended run stays on the Lock Screen for a while, above the one that follows it.
          for run in old { await run.end(nil, dismissalPolicy: .immediate) }
        }
      } else {
        await run?.end(content, dismissalPolicy: state == "replaced" ? .immediate : .after(Date().addingTimeInterval(30)))
      }
      return true
    }

    OnStartObserving { [weak self] in
      if #available(iOS 17.2, *) {
        self?.observers.append(Task { [weak self] in
          for await token in Run.pushToStartTokenUpdates {
            self?.token(token)
          }
        })
      }
      self?.observers.append(Task { [weak self] in
        await withTaskGroup(of: Void.self) { group in
          let seen = OSAllocatedUnfairLock(initialState: Set<String>())
          func follow(_ run: Run) {
            guard seen.withLock({ $0.insert(run.id).inserted }) else { return }
            group.addTask { [weak self] in
              defer { seen.withLock { _ = $0.remove(run.id) } }
              for await token in run.pushTokenUpdates {
                self?.token(token, run: run)
              }
            }
          }
          for run in Run.activities { follow(run) }
          for await run in Run.activityUpdates { follow(run) }
        }
      })
    }
    OnStopObserving { [weak self] in
      self?.observers.forEach { $0.cancel() }
      self?.observers.removeAll()
    }
  }

  private func token(_ data: Data, run: Run? = nil) {
    var event = ["apnsToken": data.map { String(format: "%02x", $0) }.joined()]
    if let attributes = run?.attributes {
      event["engineId"] = attributes.engineId
      event["turnId"] = attributes.turnId
    }
    sendEvent("activityTokens", event)
  }
}
