let start = Date(timeIntervalSince1970: 0)
let meter = ShownBlock.meter(part: 0, span: MeterSpan(from: 0, to: 48_000), ring: false,
  steps: 1, text: nil, tone: "tint")
let days = ShownBlock.time(start, show: "days", style: "body", tone: "plain")
let widget = ShownWidget(name: "Timer", tint: "green", fill: "plain", asOf: 0, staleAt: 90_000,
  moments: [
    .init(at: 0, sizes: ["small": meter]),
    .init(at: 60_000, sizes: ["medium": days]),
  ])
let ticks = widget.timeline(for: "small", after: start).dates
let midnight = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: start))!
print("preview", widget.preview(for: "medium", at: start) != nil)
print("meter", ticks.filter { $0 <= start.addingTimeInterval(48) }.count)
print("moment", ticks.contains(start.addingTimeInterval(60)))
print("expiry", ticks.contains(start.addingTimeInterval(90)))
print("midnight", widget.timeline(for: "medium", after: start).dates.contains(midnight))

for place in [WidgetPlace.inline, .circular, .rectangular] {
  precondition(place.staleSymbol == "clock.badge.exclamationmark")
}
precondition(WidgetPlace.small.staleSymbol == nil)
