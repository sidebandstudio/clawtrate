import ActivityKit
import SwiftUI
import WidgetKit

extension Working {
  static func read(_ engine: String) -> Working {
    guard let data = BriefKeychain.read("working.\(engine)"),
      let working = try? JSONDecoder().decode(Working.self, from: data)
    else { return Working() }
    return working
  }

  func run(_ task: BotActivity, _ state: RunState, since: Double, stale: Bool = false) -> BotRun {
    // Pushes can name a bot by its private notification code.
    let bot = owners[task.taskId] ?? task.botId
    let face = Faces.read(task.engineId, bot)
    return BotRun(id: "\(task.engineId)/\(task.taskId)/\(task.turnId)", name: names[bot] ?? task.name,
      task: tasks[task.taskId], face: face?.scenes[state.rawValue], tint: face?.tint ?? "green",
      state: state, since: Date(timeIntervalSince1970: since), stale: stale, url: task.url)
  }
}

private struct Faces: Decodable {
  let tint: String
  let scenes: [String: BotScene]

  static func read(_ engine: String, _ bot: String) -> Faces? {
    guard let data = BriefKeychain.read("face.\(engine).\(bot)") else { return nil }
    return try? JSONDecoder().decode(Faces.self, from: data)
  }
}

private struct Runs: TimelineEntry {
  var date = Date()
  var rows: [BotRun] = []
  var idle: BotRun?
}

private struct NowProvider: TimelineProvider {
  func placeholder(in context: Context) -> Runs { Runs() }
  private func current() -> Runs {
    var runs = Runs()
    for account in BriefKeychain.accounts() where account.hasPrefix("working.") {
      let engine = String(account.dropFirst("working.".count))
      let working = Working.read(engine)
      for item in working.items {
        let task = BotActivity(engineId: engine, botId: item.botId, taskId: item.taskId, turnId: item.turnId)
        let state: RunState = item.state == .working ? .working : .needsYou
        var run = working.run(task, state, since: item.since)
        if state == .working {
          run.asOf = working.confirmed
          run.stale = run.expires.map { $0 <= runs.date } ?? true
        }
        runs.rows.append(run)
      }
      if runs.rows.isEmpty, runs.idle == nil, let bot = working.idle,
        let scene = Faces.read(engine, bot)?.scenes["idle"] {
        runs.idle = BotRun(id: bot, face: scene)
      }
    }
    runs.rows.sort { $0.state == .needsYou && $1.state != .needsYou }
    return runs
  }

  func getSnapshot(in context: Context, completion: @escaping (Runs) -> Void) {
    completion(current())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<Runs>) -> Void) {
    Task {
      await WidgetRefresh.fetch()
      var runs = current()
      var entries = [runs]
      for date in Set(runs.rows.compactMap(\.expires)).sorted() where date > runs.date {
        runs.date = date
        for index in runs.rows.indices where runs.rows[index].expires == date {
          runs.rows[index].stale = true
        }
        entries.append(runs)
      }
      completion(Timeline(entries: entries, policy: .never))
    }
  }
}

private struct RunList: View {
  let runs: Runs
  @Environment(\.widgetFamily) var family
  @Environment(\.widgetRenderingMode) var mode
  @Environment(\.colorScheme) var scheme

  var body: some View {
    let dark = scheme == .dark
    let plain = mode != .fullColor
    Group {
      if family == .accessoryRectangular {
        RunLine(runs: runs.rows)
      } else {
        RunBoard(runs: runs.rows, idle: runs.idle, small: family == .systemSmall,
          rows: family == .systemLarge ? 6 : 3, dark: dark, plain: plain)
      }
    }
    .containerBackground(for: .widget) { WidgetInk(tint: "green", dark: dark, plain: plain).surface }
    .widgetURL(runs.rows.first?.url)
  }
}

struct WorkingWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "working", provider: NowProvider()) { RunList(runs: $0) }
      .configurationDisplayName("Working now")
      .description("See which bots are working and which need you.")
      .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
  }
}

private extension ActivityViewContext where Attributes == BotActivity {
  var run: BotRun {
    Working.read(attributes.engineId).run(attributes, state.state,
      since: state.since, stale: isStale)
  }
}

private struct Banner: View {
  let run: BotRun
  @Environment(\.colorScheme) var scheme
  var body: some View {
    RunBanner(run: run, ink: run.ink(dark: scheme == .dark))
      .padding(.horizontal, 18).padding(.vertical, 16).widgetURL(run.url)
  }
}

struct LiveRun: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: BotActivity.self) { context in
      Banner(run: context.run)
    } dynamicIsland: { context in
      let run = context.run
      let ink = run.ink(dark: true)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.bottom) {
          RunBanner(run: run, ink: ink).padding(.horizontal, 8)
        }
      } compactLeading: {
        RunFace(run: run, ink: ink).frame(width: 26, height: 26).padding([.top, .trailing], 4)
      } compactTrailing: {
        RunStanding(run: run, ink: ink, size: 14).frame(maxWidth: 70)
      } minimal: {
        RunFace(run: run, ink: ink).frame(width: 26, height: 26).padding([.top, .trailing], 4)
      }
      .widgetURL(run.url)
      .keylineTint(ink.color(run.state.tone))
    }
  }
}
