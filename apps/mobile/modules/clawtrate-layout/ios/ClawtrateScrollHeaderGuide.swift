import ExpoModulesCore
import OSLog
import UIKit

/// Measures the status items from the header's own origin, including inside a native sheet.
final class ClawtrateScrollHeaderGuide: ExpoView {
  let onClearanceChange = EventDispatcher()
  private static let log = Logger(subsystem: "dev.clawtrate.mobile", category: "layout")
  private var reported: CGFloat?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    reported = nil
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

  private func report() {
    #if canImport(UIKit, _version: 9127.0.85)
    guard #available(iOS 27.1, *), let window, let scene = window.windowScene,
      let status = scene.statusBarManager, bounds.width > 0 else { return }
    let space = scene.effectiveGeometry.coordinateSpace
    let statusFrame = space.convert(status.statusBarFrame, to: window)
    let rail = max(window.safeAreaInsets.left, window.safeAreaInsets.right,
      safeAreaInsets.left, safeAreaInsets.right)
    let side = !statusFrame.isEmpty && statusFrame.width < window.bounds.width - rail
      && statusFrame.height < window.bounds.height
    let bottom = status.isStatusBarHidden ? 0 : side ? statusFrame.maxY : 2 * rail
    let top = convert(bounds.origin, to: window).y
    let height = max(0, bottom - top)
    guard reported != height else { return }
    reported = height
    onClearanceChange(["height": height])
    Self.log.notice("scroll header top=\(top, privacy: .public) bottom=\(bottom, privacy: .public) status=\(String(describing: statusFrame), privacy: .public)")
    #endif
  }
}
