import ActivityKit
import SwiftUI
import WidgetKit

struct Working: Decodable {
  struct Item: Decodable {
    let botId, taskId: String
    let state: BotActivity.State
    let since: Double
  }

  let names: [String: String]
  let items: [Item]

  static func read(_ engine: String) -> Working? {
    guard let data = BriefKeychain.read("working.\(engine)") else { return nil }
    return try? JSONDecoder().decode(Working.self, from: data)
  }
}

private extension BotActivity.State {
  var label: String {
    switch self {
    case .working: "Working"
    case .needsYou: "Needs you"
    case .done: "Done"
    case .stopped: "Stopped"
    case .failed: "Failed"
    }
  }

  var symbol: String {
    switch self {
    case .working: "waveform"
    case .needsYou: "hand.raised.fill"
    case .done: "checkmark"
    case .stopped: "stop.fill"
    case .failed: "exclamationmark.triangle.fill"
    }
  }

  func color(_ ink: WidgetInk) -> Color {
    switch self {
    case .working, .done: ink.color("tint")
    case .needsYou: ink.color("warn")
    case .stopped: ink.color("quiet")
    case .failed: ink.color("bad")
    }
  }
}

private struct Runs: TimelineEntry {
  let date = Date()
  var rows: [(BotActivity, BotActivity.State)] = []
}

private struct NowProvider: TimelineProvider {
  func placeholder(in context: Context) -> Runs { Runs() }
  func getSnapshot(in context: Context, completion: @escaping (Runs) -> Void) {
    var runs = Runs()
    for account in BriefKeychain.accounts() where account.hasPrefix("working.") {
      let engine = String(account.dropFirst("working.".count))
      for item in Working.read(engine)?.items ?? [] {
        runs.rows.append((BotActivity(engineId: engine, botId: item.botId, taskId: item.taskId), item.state))
      }
    }
    runs.rows.sort { $0.1 == .needsYou && $1.1 != .needsYou }
    completion(runs)
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<Runs>) -> Void) {
    getSnapshot(in: context) { completion(Timeline(entries: [$0], policy: .never)) }
  }
}

private struct RunList: View {
  let runs: Runs
  @Environment(\.widgetFamily) var family
  @Environment(\.widgetRenderingMode) var mode
  @Environment(\.colorScheme) var scheme

  var body: some View {
    let ink = WidgetInk(tint: "green", dark: scheme == .dark, plain: mode != .fullColor)
    let locked = family.place.locked
    let small = family == .systemSmall
    let limit = locked ? 2 : small ? 2 : family == .systemLarge ? 8 : 3
    VStack(alignment: .leading, spacing: locked ? 3 : 9) {
      if !locked {
        Text("Working now").font(.custom("Figtree-SemiBold", size: 17))
      }
      if runs.rows.isEmpty {
        Text("No bots working").font(.subheadline).foregroundStyle(.secondary)
      }
      ForEach(0..<min(runs.rows.count, limit), id: \.self) { index in
        let (task, state) = runs.rows[index]
        let row = HStack(spacing: 7) {
          Image(systemName: state.symbol).foregroundStyle(state.color(ink))
            .widgetAccentable().frame(width: 16).accessibilityLabel(state.label)
          Text(task.name).privacySensitive().layoutPriority(1)
          Spacer(minLength: 0)
          if !locked && !small {
            Text(state.label).foregroundStyle(state.color(ink))
          }
        }.font(.custom("Figtree-Medium", size: locked ? 13 : 15)).lineLimit(1)
        if locked { row } else if let url = task.url { Link(destination: url) { row } }
      }
      if !locked {
        Spacer(minLength: 0)
        if runs.rows.count > limit {
          Text("+\(runs.rows.count - limit) more").font(.caption).foregroundStyle(.secondary)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .containerBackground(for: .widget) { ink.surface }
    .widgetURL(runs.rows.first?.0.url)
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

private struct RunStatus: View {
  let context: ActivityViewContext<BotActivity>
  @Environment(\.colorScheme) var scheme

  var body: some View {
    let state = context.state.state
    let ink = WidgetInk(tint: "green", dark: scheme == .dark, plain: false)
    HStack(spacing: 14) {
      Image(systemName: state.symbol).font(.title2.weight(.semibold))
        .foregroundStyle(state.color(ink)).frame(width: 44, height: 44)
        .background(state.color(ink).opacity(0.14), in: Circle()).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 3) {
        Text(context.attributes.name).font(.headline).privacySensitive()
        Text(state.label).font(.subheadline).foregroundStyle(state.color(ink))
      }.lineLimit(1).layoutPriority(1)
      Spacer(minLength: 0)
      if state == .working {
        Text(Date(timeIntervalSince1970: context.state.since), style: .timer)
          .monospacedDigit().multilineTextAlignment(.trailing).frame(width: 84)
      }
    }
  }
}

struct LiveRun: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: BotActivity.self) { context in
      RunStatus(context: context).padding(18).widgetURL(context.attributes.url)
    } dynamicIsland: { context in
      let state = context.state.state
      let color = state.color(WidgetInk(tint: "green", dark: true, plain: false))
      return DynamicIsland {
        DynamicIslandExpandedRegion(.bottom) {
          RunStatus(context: context).padding(.horizontal, 8)
        }
      } compactLeading: {
        Image(systemName: state.symbol).foregroundStyle(color).accessibilityLabel(state.label)
      } compactTrailing: {
        if state == .working {
          Text(Date(timeIntervalSince1970: context.state.since), style: .timer)
            .font(.caption.monospacedDigit()).frame(width: 48)
        } else {
          Text(state.label).font(.caption2.weight(.semibold)).foregroundStyle(color)
        }
      } minimal: {
        Image(systemName: state.symbol).foregroundStyle(color).accessibilityLabel(state.label)
      }
      .widgetURL(context.attributes.url)
      .keylineTint(color)
    }
  }
}
