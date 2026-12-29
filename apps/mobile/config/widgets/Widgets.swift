import AppIntents
import SwiftUI
import WidgetKit

@main
struct ClawtrateWidgets: WidgetBundle {
  // WidgetBundleBuilder has no else branch for systems without widget pushes.
  private var botWidget: some Widget {
    if #available(iOS 26, *) {
      return WidgetBundleBuilder.buildOptional(WidgetBundleBuilder.buildLimitedAvailability(PushWidget()))
    }
    return WidgetBundleBuilder.buildOptional(WidgetBundleBuilder.buildLimitedAvailability(BotsWidget()))
  }

  var body: some Widget {
    botWidget
    WorkingWidget()
    LiveRun()
  }
}

extension BotActivity {
  var url: URL? {
    var link = URLComponents()
    link.scheme = Bundle.main.bundleIdentifier?.replacingOccurrences(of: ".widgets", with: "")
    link.host = "task"
    link.queryItems = [
      URLQueryItem(name: "engineId", value: engineId),
      URLQueryItem(name: "botId", value: botId),
      URLQueryItem(name: "taskId", value: taskId),
    ]
    return link.url
  }

  var name: String {
    Brief.botName(engineId: engineId, botId: botId, kept: BriefKeychain.read)
      ?? Working.read(engineId).names[botId] ?? "Clawtrate"
  }
}

extension WidgetFamily {
  var place: WidgetPlace {
    switch self {
    case .systemMedium: .medium
    case .systemLarge: .large
    case .accessoryCircular: .circular
    case .accessoryRectangular: .rectangular
    case .accessoryInline: .inline
    default: .small
    }
  }
}

private struct Entry: TimelineEntry {
  let date: Date
  let choice: Choice?
}

private extension ShownBlock {
  var changesAtMidnight: Bool {
    switch self {
    case .time(_, let show, _, _): show == "day" || show == "days"
    case .stack(_, let items, _, _, _, _, _), .grid(_, let items, _):
      items.contains(where: \.changesAtMidnight)
    default: false
    }
  }
}

private struct Provider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> Entry { Entry(date: .now, choice: nil) }

  func snapshot(for configuration: PickWidget, in context: Context) async -> Entry {
    let all = Kept.all()
    let choice = configuration.choice.map { selected in all.first { $0.id == selected.id } }
      ?? all.first { $0.widget.moments.first?.sizes[context.family.place.rawValue] != nil }
    return Entry(date: .now, choice: choice)
  }

  func timeline(for configuration: PickWidget, in context: Context) async -> Timeline<Entry> {
    await WidgetRefresh.fetch()
    let first = await snapshot(for: configuration, in: context)
    var entries = [first]
    var policy = TimelineReloadPolicy.never
    if let choice = first.choice {
      var times = Set(choice.widget.moments.map(\.at))
      if let stale = choice.widget.staleAt { times.insert(stale) }
      let size = context.family.place.rawValue
      let layouts = choice.widget.moments.compactMap { $0.sizes[size] }
      let now = first.date.timeIntervalSince1970 * 1000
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
        let today = calendar.startOfDay(for: first.date)
        for day in 1...14 {
          if let date = calendar.date(byAdding: .day, value: day, to: today) {
            times.insert(date.timeIntervalSince1970 * 1000)
            policy = .after(date)
          }
        }
      }
      for time in times.sorted() where time > now {
        entries.append(Entry(date: Date(timeIntervalSince1970: time / 1000), choice: choice))
      }
    }
    return Timeline(entries: entries, policy: policy)
  }
}

private struct Face: View {
  let entry: Entry
  @Environment(\.widgetFamily) var family
  @Environment(\.widgetRenderingMode) var mode
  @Environment(\.colorScheme) var scheme
  @Environment(\.showsWidgetContainerBackground) var background

  var body: some View {
    let widget = entry.choice?.widget
    let ink = WidgetInk(tint: widget?.tint ?? "green", dark: scheme == .dark,
      plain: mode != .fullColor || !background, fill: widget?.fill ?? "plain")
    let place = family.place
    let at = (entry.date.timeIntervalSince1970 * 1000).rounded()
    Group {
      if let widget,
        let block = widget.moments.last(where: { $0.at <= at })?.sizes[place.rawValue] {
        WidgetFace(block: block, widget: widget, place: place, ink: ink,
          stale: widget.staleAt.map { at >= $0 } ?? false)
          .privacySensitive()
      } else if place == .circular {
        Image(systemName: "rectangle.badge.plus").accessibilityLabel("Ask a bot for a widget")
      } else {
        Text(widget == nil ? "Ask a bot for a widget" : "Choose another widget for this size")
          .font(.subheadline).multilineTextAlignment(.center)
      }
    }
    .environment(\.widgetMoment, entry.date)
    .environment(\.widgetSay) { words in
      entry.choice?.task.url?.appending(queryItems: [URLQueryItem(name: "say", value: words)])
    }
    .containerBackground(for: .widget) { ink.surface }
    .widgetURL(entry.choice?.task.url)
  }
}

private struct BotsWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: "bot", intent: PickWidget.self, provider: Provider()) {
      Face(entry: $0)
    }
    .configurationDisplayName("A bot’s widget")
    .description("Choose a widget a bot made for you.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular,
      .accessoryCircular, .accessoryInline])
  }
}

@available(iOS 26, *)
private struct PushWidget: Widget {
  var body: some WidgetConfiguration { BotsWidget().body.pushHandler(WidgetPush.self) }
}
