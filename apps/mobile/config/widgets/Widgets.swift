import AppIntents
import SwiftUI
import WidgetKit

@main
struct ClawtrateWidgets: WidgetBundle {
  // WidgetBundleBuilder has no else branch for systems without widget pushes.
  private func refreshing<W: Widget>(_ widget: W.Type) -> some Widget {
    if #available(iOS 26, *) {
      return WidgetBundleBuilder.buildOptional(WidgetBundleBuilder.buildLimitedAvailability(PushWidget<W>()))
    }
    return WidgetBundleBuilder.buildOptional(WidgetBundleBuilder.buildLimitedAvailability(widget.init()))
  }

  var body: some Widget {
    refreshing(BotsWidget.self)
    refreshing(WorkingWidget.self)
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

  var url: URL? {
    guard let appId = choice?.appId else { return choice?.task.url }
    return choice?.task.url?.appending(queryItems: [URLQueryItem(name: "appId", value: appId)])
  }
}

private struct Provider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> Entry { Entry(date: .now, choice: nil) }

  func snapshot(for configuration: PickWidget, in context: Context) async -> Entry {
    let all = Kept.all(for: configuration.choice.map { [$0.id] })
    let choice = configuration.choice.map { selected in all.first { $0.id == selected.id } }
      ?? all.first { $0.widget.moments.first?.sizes[context.family.place.rawValue] != nil }
    return Entry(date: .now, choice: choice)
  }

  func timeline(for configuration: PickWidget, in context: Context) async -> Timeline<Entry> {
    await WidgetRefresh.fetch()
    let first = await snapshot(for: configuration, in: context)
    guard let choice = first.choice else { return Timeline(entries: [first], policy: .never) }
    let timeline = choice.widget.timeline(for: context.family.place.rawValue, after: first.date)
    let entries = timeline.dates.map { Entry(date: $0, choice: choice) }
    return Timeline(entries: [first] + entries, policy: timeline.reload.map(TimelineReloadPolicy.after) ?? .never)
  }
}

private struct Face: View {
  let entry: Entry
  @Environment(\.widgetFamily) var family
  @Environment(\.widgetRenderingMode) var mode
  @Environment(\.colorScheme) var scheme
  @Environment(\.showsWidgetContainerBackground) var background

  var body: some View {
    let place = family.place
    let show = WidgetSnapshot.showsWords(on: place, background: background,
      accented: mode == .accented, read: BriefKeychain.read)
    let widget = show ? entry.choice?.widget : nil
    let ink = WidgetInk(tint: widget?.tint ?? "green", dark: scheme == .dark,
      plain: mode != .fullColor || !background, fill: widget?.fill ?? "plain")
    let at = (entry.date.timeIntervalSince1970 * 1000).rounded()
    Group {
      if !show {
        Image(systemName: "lock.fill").accessibilityLabel("Clawtrate")
      } else if let widget,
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
    .widgetURL(entry.url)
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
private struct PushWidget<W: Widget>: Widget {
  var body: some WidgetConfiguration { W().body.pushHandler(WidgetPush.self) }
}
