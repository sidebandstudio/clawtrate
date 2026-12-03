import ExpoModulesCore
import OSLog
import UIKit

/// An invisible view that fills the window and reports, whenever its layout or
/// traits change, what the screen layout needs from UIKit: the size, whether the
/// device has a hinge, the horizontal size class, the edge the system keeps for
/// a vertical bar, the safe area, and the reserved regions (the fold is a
/// division, the camera block an occlusion). Positions are in this view's
/// coordinates, which are the window's.
///
/// The hinge, bar-edge and reserved-region APIs are new in the iOS 27.1 SDK
/// (UIKit 9127.0.85). Xcode 27.0's SDK lacks them, so the code that uses them is
/// compiled only with the newer SDK and runs only on iOS 27.1 or later. On any
/// other iPhone the view reports no hinge, no bar and no regions, and the app
/// keeps its phone layout.
final class ClawtrateLayoutView: ExpoView {
  let onLayoutChange = EventDispatcher()
  private static let log = Logger(subsystem: "dev.clawtrate.mobile", category: "layout")
  private var sent: NSDictionary?
  /// UIKit reports a hinge only on a device that has one; until it does, there is none.
  private var hasHinge = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    // Before iOS 17 there is no hinge, and a portrait iPhone keeps its size class.
    if #available(iOS 17.0, *) {
      registerForTraitChanges([UITraitHorizontalSizeClass.self, UITraitVerticalSizeClass.self]) {
        (view: ClawtrateLayoutView, _: UITraitCollection) in
        view.report()
      }
    }
    #if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      addInteraction(
        UIHingeInteraction { [weak self] _, update in
          // Having a hinge is the device's; the angle and the status do not change it.
          guard let self, update.hinge != nil, !self.hasHinge else { return }
          self.hasHinge = true
          self.installVerticalBarWhenAttached()
          self.report()
        })
      registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) {
        (view: ClawtrateLayoutView, _: UITraitCollection) in
        view.report()
      }
    }
    #endif
  }

  #if targetEnvironment(simulator)
  private let probe = RawTouchProbe()
  private lazy var observer: UITapGestureRecognizer = {
    let gesture = UITapGestureRecognizer()
    gesture.delegate = probe
    gesture.cancelsTouchesInView = false
    gesture.delaysTouchesBegan = false
    gesture.delaysTouchesEnded = false
    return gesture
  }()
  #endif

  override func didMoveToWindow() {
    super.didMoveToWindow()
    #if targetEnvironment(simulator)
    observer.view?.removeGestureRecognizer(observer)
    window?.addGestureRecognizer(observer)
    #endif
    sent = nil
    installVerticalBarWhenAttached()
    report()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    report()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    report()
  }

  private func installVerticalBarWhenAttached() {
    guard hasHinge, let window, !ClawtrateVerticalBar.isInstalled(in: window) else { return }
    // Leave UIKit's interaction or window-attachment callback before moving the root.
    DispatchQueue.main.async { [weak self, weak window] in
      guard let self, let window, self.window === window else { return }
      ClawtrateVerticalBar.install(in: window, hingeConfirmed: self.hasHinge)
      self.report()
    }
  }

  private func report() {
    guard let window, bounds.width > 0, bounds.height > 0 else { return }
    let regular = traitCollection.horizontalSizeClass == .regular
    var barEdge = "none"
    var regions: [[String: Any]] = []
    #if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      let leftToRight = effectiveUserInterfaceLayoutDirection == .leftToRight
      switch traitCollection.verticalBarEdge {
      case .leading: barEdge = leftToRight ? "left" : "right"
      case .trailing: barEdge = leftToRight ? "right" : "left"
      default: break
      }
      let kinds: [(UIView.ReservedRegion.Kind, String)] = [(.division, "division"), (.occlusion, "occlusion")]
      for (kind, name) in kinds {
        for region in reservedRegions(kind: kind) where region.isActive {
          let frame = region.frame.intersection(bounds)
          guard !frame.isNull, !frame.isEmpty else { continue }
          regions.append([
            "kind": name,
            "x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height,
          ])
        }
      }
    }
    #endif
    // The inner display turns with the device; the outer one and every other iPhone stay upright.
    ClawtrateOrientation.allowTurning(window, hasHinge && regular)
    let insets = safeAreaInsets
    let (width, height) = (bounds.width, bounds.height)
    let nativeBar = ClawtrateVerticalBar.isInstalled(in: window)
    let metrics: [String: Any] = [
      "width": width,
      "height": height,
      "hasHinge": hasHinge,
      "sizeClass": regular ? "regular" : "compact",
      "verticalBarEdge": barEdge,
      "nativeBar": nativeBar,
      "safeArea": [
        "top": insets.top, "bottom": insets.bottom, "left": insets.left, "right": insets.right,
      ],
      "regions": regions,
    ]
    let next = metrics as NSDictionary
    guard sent?.isEqual(next) != true else { return }
    sent = next
    onLayoutChange(metrics)
    // One line per change, so a check can tell what the app measured.
    let (hinge, sizeClass, count) = (hasHinge, regular ? "regular" : "compact", regions.count)
    let safe = [insets.top, insets.bottom, insets.left, insets.right].map { String(Int($0)) }
      .joined(separator: ",")
    Self.log.notice(
      "window \(Int(width), privacy: .public)x\(Int(height), privacy: .public) hinge=\(hinge, privacy: .public) sizeClass=\(sizeClass, privacy: .public) bar=\(barEdge, privacy: .public) regions=\(count, privacy: .public) safe=\(safe, privacy: .public) nativeBar=\(nativeBar, privacy: .public)"
    )
  }
}

#if targetEnvironment(simulator)
// Observation only. Declining each touch keeps the recognizer out of the gesture.
private final class RawTouchProbe: NSObject, UIGestureRecognizerDelegate {
  private static let log = Logger(subsystem: "dev.clawtrate.mobile", category: "raw-proof")

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard let window = gestureRecognizer.view as? UIWindow else { return false }
    func tab(_ view: UIView) -> UIView? {
      if view.accessibilityIdentifier == "action-tab-raw" { return view }
      for child in view.subviews {
        if let found = tab(child) { return found }
      }
      return nil
    }
    guard let raw = tab(window) else { return false }
    let point = touch.location(in: window)
    let frame = raw.convert(raw.bounds, to: window)
    var target = touch.view
    var path: [String] = []
    let ids = ["action-tab-readable", "action-tab-raw", "action-result", "action-readable", "action-line", "action-body", "action-card", "transcript", "jump-to-latest", "back", "conversation-tasks", "read-only"]
    while let item = target {
      if let id = item.accessibilityIdentifier, ids.contains(id) { path.append(id) }
      if let scroll = item as? UIScrollView {
        path.append("scroll(decelerating=\(scroll.isDecelerating),offset=\(Int(scroll.contentOffset.y)))")
      }
      target = item.superview
    }
    let detail = "touch x=\(Int(point.x)) y=\(Int(point.y)) raw=\(NSCoder.string(for: frame)) target=\(path.joined(separator: "/"))"
    Self.log.notice("raw-proof \(detail, privacy: .public)")
    return false
  }
}
#endif
