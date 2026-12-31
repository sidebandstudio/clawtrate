import ExpoModulesCore
import SwiftUI

final class WidgetPreview: ExpoView {
  var widget: ShownWidget?
  var place: WidgetPlace?
  var points = CGSize.zero
  var dark = false
  private var face: UIView?

  func show() {
    face?.removeFromSuperview()
    guard let widget, let place, points.width > 0 else { return }
    let configuration = UIHostingConfiguration {
      PreviewFace(widget: widget, place: place, dark: dark || place.locked)
    }.margins(.all, 0)
    let view = configuration.makeContentView()
    addSubview(view)
    face = view
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard let face, points.width > 0 else { return }
    let scale = min(1, bounds.width / points.width)
    face.bounds = CGRect(origin: .zero, size: points)
    face.center = CGPoint(x: bounds.midX, y: bounds.midY)
    face.transform = CGAffineTransform(scaleX: scale, y: scale)
  }
}

private struct PreviewFace: View {
  let widget: ShownWidget
  let place: WidgetPlace
  let dark: Bool

  var body: some View {
    let ink = WidgetInk(tint: widget.tint, dark: dark, plain: place.locked, fill: widget.fill)
    let start = Date.now
    let timeline = widget.timeline(for: place.rawValue, after: start)
    TimelineView(.explicit([start] + timeline.dates)) { context in
      let now = max(context.date, Date.now)
      let at = now.timeIntervalSince1970 * 1000
      let block = widget.preview(for: place.rawValue, at: now)
      let face = WidgetFace(block: block, widget: widget, place: place,
        ink: ink, stale: widget.staleAt.map { at >= $0 } ?? false)
      face
        .padding(.horizontal, place.locked ? 8 : 16)
        .padding(.vertical, place.locked ? 0 : 16)
        .background {
          if place.locked { Color(white: 0.18) } else { ink.surface }
        }
        .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous))
        .accessibilityRepresentation {
          VStack {
            Text(widget.name)
            face
          }.accessibilityElement(children: .combine)
        }
        .environment(\.widgetMoment, now)
    }
    .environment(\.colorScheme, dark ? .dark : .light)
    // The Home Screen draws a widget's words no larger than this either.
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
  }
}
