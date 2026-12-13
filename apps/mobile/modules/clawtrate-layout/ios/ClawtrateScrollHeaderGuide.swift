import ExpoModulesCore
import OSLog
import UIKit

/// Measures the status items from the header's own origin, including inside a native sheet.
final class ClawtrateScrollHeaderGuide: ExpoView {
  let onClearanceChange = EventDispatcher()
  private static let log = Logger(subsystem: "dev.clawtrate.mobile", category: "layout")
  private var reported: CGFloat?
  private var reportedWindow: CGSize?
  var bodyID = "" {
    didSet {
      if bodyID != oldValue {
        reported = nil
        setNeedsLayout()
      }
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    reported = nil
    report()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    report()
  }

  override func updateConstraints() {
    report()
    super.updateConstraints()
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    report()
  }

  private func report() {
    #if canImport(UIKit, _version: 9127.0.85)
    guard #available(iOS 27.1, *), let window, bounds.width > 0, !bodyID.isEmpty else { return }
    let header = convert(bounds, to: window)
    let edges = window.bounds
    // UIKit reserves a rectangle at the top of the side rail for the status indicators.
    // Query from this view so a sheet reports only the regions that reach its own layout.
    let bottom = reservedRegions(kind: .occlusion)
      .map { convert($0.frame, to: window) }
      .filter { region in
        region.minY <= edges.minY
          && (region.minX <= edges.minX || region.maxX >= edges.maxX)
          && region.minX < header.maxX && region.maxX > header.minX
      }
      .map(\.maxY)
      .max() ?? 0
    let top = header.minY
    let height = max(0, bottom - top)
    guard reported != height || reportedWindow != edges.size else { return }
    reported = height
    reportedWindow = edges.size
    onClearanceChange(["height": height])
    Self.log.notice("scroll header \(self.bodyID, privacy: .public) window=\(Int(edges.width), privacy: .public)x\(Int(edges.height), privacy: .public) top=\(top, privacy: .public) bottom=\(bottom, privacy: .public)")
    #endif
  }
}
