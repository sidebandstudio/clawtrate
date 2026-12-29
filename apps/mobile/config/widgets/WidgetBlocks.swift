import Charts
import SwiftUI
import WidgetKit

/// The colours of `WIDGET_COLORS` in packages/core/src/widgets.ts.
struct WidgetInk {
  let tint: String
  let dark: Bool
  /// Tinted and clear Home Screens, and the Lock Screen, give their own colour: only weight is left.
  let plain: Bool
  /// "tint" is on the widget's own colour, the same on light and dark.
  var fill = "plain"
  private var filled: Bool { fill == "tint" && !plain }

  private static let tints: [String: (light: UInt32, dark: UInt32)] = [
    "green": (0x1F7A38, 0x58C26F), "blue": (0x2F5FD6, 0x7DA4FF), "orchid": (0x9A3FB8, 0xCF7EE8),
    "violet": (0x6B49D1, 0xB49AFF), "yellow": (0x8A5B00, 0xF6BD3B), "pink": (0xC2305F, 0xFF7FA7),
    "sky": (0x0A6E9E, 0x45BDF5), "lime": (0x4C7A10, 0xA5D955),
  ]

  static func hex(_ value: UInt32) -> Color {
    Color(
      red: Double(value >> 16 & 0xFF) / 255, green: Double(value >> 8 & 0xFF) / 255,
      blue: Double(value & 0xFF) / 255)
  }

  private var pair: (light: UInt32, dark: UInt32) { Self.tints[tint] ?? Self.tints["green"]! }

  var accent: Color {
    return Self.hex(dark ? pair.dark : pair.light)
  }

  func color(_ tone: String) -> Color {
    if plain { return tone == "quiet" ? .primary.opacity(0.65) : .primary }
    if filled {
      switch tone {
      case "quiet": return .white.opacity(0.82)
      case "good": return Self.hex(0xC8FFE8)
      case "warn": return Self.hex(0xFFE3A6)
      case "bad": return Self.hex(0xFFD5D0)
      default: return .white
      }
    }
    switch tone {
    case "quiet": return Self.hex(dark ? 0xB4B6B9 : 0x55575B)
    case "tint": return accent
    case "good": return Self.hex(dark ? 0x3EE6C1 : 0x0A6E5C)
    case "warn": return Self.hex(dark ? 0xF0B45A : 0x935600)
    case "bad": return Self.hex(dark ? 0xFF8A80 : 0xB3261E)
    default: return Self.hex(dark ? 0xF3F3F2 : 0x111213)
    }
  }

  @ViewBuilder var surface: some View {
    if filled {
      Self.hex(pair.light).overlay(
        LinearGradient(colors: [.clear, .black.opacity(0.22)], startPoint: .top, endPoint: .bottom))
    } else {
      Self.hex(dark ? 0x1C1D1F : 0xFFFFFF)
        .overlay(fill == "soft" ? accent.opacity(dark ? 0.13 : 0.1) : .clear)
    }
  }
  /// Behind a large icon.
  var badge: Color { filled || plain ? card : accent.opacity(dark ? 0.2 : 0.14) }
  var card: Color {
    if plain { return .primary.opacity(0.1) }
    if filled { return .white.opacity(0.14) }
    return dark ? .white.opacity(0.07) : .black.opacity(0.045)
  }
  var track: Color {
    if plain { return .primary.opacity(0.2) }
    if filled { return .white.opacity(0.26) }
    return dark ? .white.opacity(0.14) : .black.opacity(0.1)
  }
}

/// Where a block is drawn: it decides how large its words are.
enum WidgetPlace: String {
  case small, medium, large, circular, rectangular, inline
  var locked: Bool { self == .circular || self == .rectangular || self == .inline }
}

private struct MomentKey: EnvironmentKey { static let defaultValue = Date.now }
private struct SayKey: EnvironmentKey { static let defaultValue: (String) -> URL? = { _ in nil } }
extension EnvironmentValues {
  /// Opens the widget's chat with these words written.
  var widgetSay: (String) -> URL? {
    get { self[SayKey.self] }
    set { self[SayKey.self] = newValue }
  }
  /// The moment a timeline entry is drawn for, which is later than when iOS draws it.
  var widgetMoment: Date {
    get { self[MomentKey.self] }
    set { self[MomentKey.self] = newValue }
  }
}

struct BlockView: View {
  @Environment(\.widgetMoment) private var moment
  @Environment(\.widgetSay) private var link
  let block: ShownBlock
  let ink: WidgetInk
  let place: WidgetPlace

  private func gap(_ name: String) -> CGFloat {
    let gaps: [String: CGFloat] = ["none": 0, "small": 5, "medium": 10, "large": 18]
    return (gaps[name] ?? 5) * (place.locked ? 0.5 : 1)
  }

  private func font(_ style: String) -> Font {
    if place.locked {
      switch style {
      case "hero", "figure", "headline", "title": return .system(size: place == .circular ? 16 : 15, weight: .semibold)
      case "label": return .system(size: 12, weight: .semibold)
      case "note": return .system(size: 12)
      default: return .system(size: 14)
      }
    }
    switch style {
    case "hero": return .custom("Figtree-SemiBold", size: place == .large ? 68 : 54)
    case "figure": return .custom("Figtree-SemiBold", size: place == .large ? 40 : 34)
    case "headline":
      return .custom("Figtree-SemiBold", size: place == .large ? 32 : place == .medium ? 26 : 22)
    case "title": return .custom("Figtree-SemiBold", size: place == .large ? 20 : 17)
    case "label": return .custom("Figtree-SemiBold", size: 13)
    case "note": return .custom("Figtree-Regular", size: 12)
    default: return .custom("Figtree-Medium", size: 14)
    }
  }

  var body: some View {
    switch block {
    case let .stack(_, items, space, _, _, _, true): led(items, space: gap(space))
    case let .stack(row, items, space, align, card, list, false):
      stack(row: row, items: items, space: gap(space), align: align, list: list && !place.locked)
        .padding(card ? 10 : 0)
        .background(card ? ink.card : .clear, in: RoundedRectangle(cornerRadius: 12))
    case let .grid(columns, items, space):
      Grid(horizontalSpacing: gap(space) * 1.6, verticalSpacing: gap(space)) {
        ForEach(Array(stride(from: 0, to: items.count, by: max(1, columns))), id: \.self) { start in
          GridRow {
            ForEach(start..<min(start + columns, items.count), id: \.self) { index in
              BlockView(block: items[index], ink: ink, place: place)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
          }
        }
      }
    case .space: Spacer(minLength: 0)
    case .line: Rectangle().fill(ink.track).frame(height: 1)
    case let .text(words, style, tone, lines):
      Text(words).font(font(style)).foregroundStyle(ink.color(tone)).lineLimit(lines)
        .minimumScaleFactor(style == "figure" || style == "hero" ? 0.5 : style == "title" || style == "headline" ? 0.8 : 1)
        .fixedSize(horizontal: false, vertical: lines > 1)
    case let .icon(symbol, tone, large):
      let badge = large && !place.locked
      Image(systemName: symbol)
        .font(.system(size: badge ? 17 : large ? 22 : place.locked ? 12 : 13, weight: .semibold))
        .foregroundStyle(ink.color(tone)).widgetAccentable()
        .frame(width: badge ? 34 : place.locked ? nil : 20, height: badge ? 34 : nil,
          alignment: badge ? .center : .leading)
        .background(badge ? ink.badge : .clear, in: RoundedRectangle(cornerRadius: 10))
        .accessibilityHidden(true)
    case let .meter(part, span, ring, steps, text, tone):
      meter(span?.part(at: moment) ?? part, ring: ring, steps: steps, text: text, tone: tone)
    case let .chart(kind, points, tone, ends):
      if kind == "dots" { dots(points, ink.color(tone)) } else { chart(kind == "bars", points, ink.color(tone), ends) }
    case let .time(at, show, style, tone):
      time(at, show).font(font(style)).foregroundStyle(ink.color(tone)).lineLimit(1)
        .minimumScaleFactor(0.6)
    case let .button(words, say, symbol):
      let label = HStack(spacing: 5) {
        if let symbol { Image(systemName: symbol).font(.system(size: 12, weight: .bold)) }
        Text(words).font(.custom("Figtree-SemiBold", size: 14)).lineLimit(1)
      }
      .foregroundStyle(ink.color("tint")).padding(.horizontal, 13).frame(height: 32)
      .background(ink.badge, in: Capsule()).widgetAccentable()
      if let url = link(say) { Link(destination: url) { label } } else { label }
    case .unknown: EmptyView()
    }
  }

  /// A list whose rows start with a time or a short word, so what follows lines up.
  private func led(_ rows: [ShownBlock], space: CGFloat) -> some View {
    Grid(alignment: .leading, horizontalSpacing: 7, verticalSpacing: space) {
      ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
        if case let .stack(_, items, between, align, _, _, _) = row, let first = items.first {
          let rest = ShownBlock.stack(
            row: true, items: Array(items.dropFirst()), gap: between, align: align, card: false,
            list: false, leads: false)
          GridRow {
            BlockView(block: first, ink: ink, place: place)
            BlockView(block: rest, ink: ink, place: place)
              .frame(maxWidth: .infinity, maxHeight: place.locked ? nil : 32, alignment: .leading)
          }
        }
      }
    }
  }

  @ViewBuilder
  private func stack(row: Bool, items: [ShownBlock], space: CGFloat, align: String, list: Bool)
    -> some View
  {
    let inside = ForEach(Array(items.enumerated()), id: \.offset) { _, item in
      let child = BlockView(block: item, ink: ink, place: place)
      // Columns side by side share the room, so neither is squeezed by the other's words.
      if row, item.fills {
        child.frame(maxWidth: .infinity, alignment: .topLeading)
      } else if list {
        child.frame(maxHeight: item.tall ? 60 : 32)
      } else {
        child
      }
    }
    let align = place == .circular ? "center" : align
    if row {
      // Headings side by side stay level once one side reaches from top to bottom.
      HStack(
        alignment: align == "start" || items.contains { $0.reaches } ? .top : align == "end" ? .lastTextBaseline : .center, spacing: space
      ) { inside }
    } else {
      VStack(
        alignment: align == "center" ? .center : align == "end" ? .trailing : .leading,
        spacing: space
      ) { inside }
      .frame(
        maxWidth: .infinity,
        alignment: align == "center" ? .center : align == "end" ? .trailing : .leading)
    }
  }

  @ViewBuilder
  private func meter(_ part: Double, ring: Bool, steps: Int, text: String?, tone: String) -> some View {
    if place == .circular {
      Gauge(value: part) { EmptyView() } currentValueLabel: { Text(text ?? "") }
        .gaugeStyle(.accessoryCircularCapacity)
    } else if ring {
      let width: CGFloat = place == .rectangular ? 4 : 9
      ZStack {
        Circle().stroke(ink.track, lineWidth: width)
        Circle().trim(from: 0, to: part)
          .stroke(ink.color(tone), style: StrokeStyle(lineWidth: width, lineCap: .round))
          .rotationEffect(.degrees(-90)).widgetAccentable()
        if let text {
          Text(text).font(font("figure")).foregroundStyle(ink.color("plain")).lineLimit(1)
            .minimumScaleFactor(0.4).monospacedDigit().padding(width * 1.8)
        }
      }
      .padding(width / 2).aspectRatio(1, contentMode: .fit).frame(maxWidth: .infinity)
      .accessibilityElement().accessibilityLabel(text ?? "")
      .accessibilityValue(Text(part, format: .percent.precision(.fractionLength(0))))
    } else {
      HStack(spacing: 3) {
        ForEach(0..<max(1, steps), id: \.self) { step in
          let here = min(1, max(0, part * Double(max(1, steps)) - Double(step)))
          GeometryReader { room in
            ZStack(alignment: .leading) {
              Capsule().fill(ink.track)
              Capsule().fill(ink.color(tone)).widgetAccentable()
                .frame(width: here > 0 ? max(room.size.height, room.size.width * here) : 0)
            }
          }
        }
      }
      .frame(height: place.locked ? 4 : 6)
      .accessibilityElement()
      .accessibilityLabel(Text(part, format: .percent.precision(.fractionLength(0))))
    }
  }

  private func dots(_ points: [ShownPoint], _ color: Color) -> some View {
    let high = max(points.map(\.value).max() ?? 1, 0.001)
    let rows = points.count > 14 ? 7 : 1
    let columns = Int((Double(points.count) / Double(rows)).rounded(.up))
    return Grid(horizontalSpacing: 3, verticalSpacing: 3) {
      ForEach(0..<rows, id: \.self) { row in
        GridRow {
          ForEach(0..<columns, id: \.self) { column in
            let index = column * rows + row
            let part = index < points.count ? points[index].value / high : 0
            RoundedRectangle(cornerRadius: rows == 1 ? 5 : 3)
              .fill(part > 0 ? color.opacity(0.3 + 0.7 * part) : ink.track)
              .opacity(index < points.count ? 1 : 0)
              .aspectRatio(1, contentMode: .fit)
          }
        }
      }
    }
    .widgetAccentable()
    .accessibilityElement()
    .accessibilityLabel(points.last.map { "\($0.label) \($0.value.formatted())" } ?? "")
  }

  private func columns(_ values: [Double], _ color: Color) -> some View {
    let high = max(values.max() ?? 1, 0.001)
    return GeometryReader { room in
      HStack(alignment: .bottom, spacing: values.count > 20 ? 2 : 5) {
        ForEach(Array(values.enumerated()), id: \.offset) { index, value in
          RoundedRectangle(cornerRadius: values.count > 20 ? 2 : 4)
            .fill(color.opacity(index == values.count - 1 ? 1 : 0.45))
            .frame(maxWidth: 28)
            .frame(height: max(3, room.size.height * max(0, value) / high))
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
    }
  }

  private func line(_ points: [ShownPoint], _ color: Color) -> some View {
    let values = points.map(\.value)
    let low = values.min() ?? 0
    let high = values.max() ?? 1
    let room = max((high - low) * 0.15, 0.001)
    return Chart(Array(points.enumerated()), id: \.offset) { index, point in
      AreaMark(x: .value("", index), yStart: .value("", low - room), yEnd: .value("", point.value))
        .foregroundStyle(
          .linearGradient(
            colors: [color.opacity(0.22), color.opacity(0)], startPoint: .top, endPoint: .bottom))
        .interpolationMethod(.monotone)
      LineMark(x: .value("", index), y: .value("", point.value))
        .foregroundStyle(color).lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round))
        .interpolationMethod(.monotone)
      if index == points.count - 1 {
        PointMark(x: .value("", index), y: .value("", point.value)).foregroundStyle(color)
          .symbolSize(44)
      }
    }
    .chartXAxis(.hidden).chartYAxis(.hidden)
    .chartYScale(domain: (low - room)...(high + room))
    .chartXScale(domain: 0...(Double(max(1, points.count - 1)) * 1.02))
  }

  @ViewBuilder
  private func chart(_ bars: Bool, _ points: [ShownPoint], _ color: Color, _ ends: Bool) -> some View {
    VStack(spacing: 3) {
      if bars { columns(points.map(\.value), color) } else { line(points, color) }
      if ends, let first = points.first, let last = points.last, points.count > 1 {
        HStack {
          Text(first.label)
          Spacer(minLength: 4)
          Text(last.label)
        }
        .font(font("note")).foregroundStyle(ink.color("quiet")).lineLimit(1)
      }
    }
    .frame(maxWidth: .infinity, minHeight: 24).widgetAccentable()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(points.last.map { "\($0.label) \($0.value.formatted())" } ?? "")
  }

  private func daysAway(_ at: Date) -> Int {
    let calendar = Calendar.current
    return calendar.dateComponents(
      [.day], from: calendar.startOfDay(for: moment), to: calendar.startOfDay(for: at)
    ).day ?? 0
  }

  private func time(_ at: Date, _ show: String) -> Text {
    switch show {
    case "ago", "left": return fromNow(at)
    case "timer": return Text(at, style: .timer).monospacedDigit()
    // Figtree has no narrow space, which iOS puts before AM and PM.
    case "clock":
      return Text(at.formatted(date: .omitted, time: .shortened).replacing("\u{202F}", with: " "))
    case "days": return Text(max(0, daysAway(at)), format: .number)
    case "weekday": return Text(at, format: .dateTime.weekday(.abbreviated))
    default:
      switch daysAway(at) {
      case 0: return Text("Today")
      case 1: return Text("Tomorrow")
      default: return Text(at, format: .dateTime.weekday(.abbreviated).month(.abbreviated).day())
      }
    }
  }
}

/// "in 18 minutes", "3 hours ago": kept right by the system. Before iOS 18, "18 min, 20 sec".
func fromNow(_ at: Date) -> Text {
  if #available(iOS 18, macOS 15, *) {
    let format = SystemFormatStyle.DateReference(
      to: at, allowedFields: [.day, .hour, .minute], maxFieldCount: 1)
    return Text(TimeDataSource<Date>.currentDate, format: format)
  }
  return Text(at, style: .relative)
}

extension ShownBlock {
  /// A column that a space pushes apart, so it is as high as the room.
  var reaches: Bool {
    guard case .stack(false, let items, _, _, _, _, _) = self else { return false }
    return items.contains { if case .space = $0 { true } else { $0.reaches } }
  }

  /// More than one line high.
  var tall: Bool {
    if case .stack(false, let items, _, _, _, _, _) = self { return items.count > 1 }
    return false
  }

  /// The times its meters fill between: a timeline needs an entry at each step of them.
  var spans: [MeterSpan] {
    switch self {
    case .meter(_, let span, _, _, _, _): return span.map { [$0] } ?? []
    case .stack(_, let items, _, _, _, _, _), .grid(_, let items, _): return items.flatMap(\.spans)
    default: return []
    }
  }

  /// Whether it takes a share of a row: a column, a grid or a chart, or anything with one inside.
  var fills: Bool {
    switch self {
    case .stack(let row, let items, _, _, _, _, _): return !row || items.contains { $0.fills }
    case .grid, .chart: return true
    case .meter(_, _, let ring, _, _, _): return !ring
    default: return false
    }
  }
}

/// One size of a widget, with the line that says how old it is once its values are.
struct WidgetFace: View {
  let block: ShownBlock?
  let widget: ShownWidget
  let place: WidgetPlace
  let ink: WidgetInk
  let stale: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let block {
        BlockView(block: block, ink: ink, place: place)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: edge(block))
      }
      if stale, !place.locked {
        Text("From \(fromNow(Date(timeIntervalSince1970: widget.asOf / 1000)))")
          .font(.custom("Figtree-Regular", size: 11)).foregroundStyle(ink.color("quiet")).lineLimit(1)
      }
    }
  }

  /// A column starts at the top; anything else sits in the middle of the height it leaves.
  private func edge(_ block: ShownBlock) -> Alignment {
    if place == .circular { return .center }
    if case .stack(false, _, _, _, _, _, _) = block, !place.locked { return .topLeading }
    return .leading
  }
}
