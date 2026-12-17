import ExpoModulesCore
import UIKit
import WebKit

public final class ClawtratePageSlotModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtratePageSlot")
    View(ClawtratePageSlot.self) {
      Prop("page") { (view: ClawtratePageSlot, page: String) in
        view.page = page
      }
    }
  }
}

/// Where an expanded interactive page shows (`InteractivePage.tsx`). React Native makes a new
/// native view whenever a view changes parent, and a new web view would restart the page. So
/// the page's WebView stays mounted in the chat, and while this slot is in a window it borrows
/// that WebView's inner view, found by the WebView's testID (`page`), and gives it back when it
/// leaves. Only the view moves: its WKWebView, settings and page are the same ones.
final class ClawtratePageSlot: ExpoView {
  var page = "" {
    didSet {
      guard page != oldValue else { return }
      giveBack()
      setNeedsLayout()
    }
  }
  private weak var borrowed: UIView?
  private weak var home: UIView?
  private var resized: NSKeyValueObservation?

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { giveBack() } else { setNeedsLayout() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if borrowed == nil { borrow() }
    if let borrowed, borrowed.frame != bounds { borrowed.frame = bounds }
  }

  private func borrow() {
    guard let window, !page.isEmpty, let holder = find(page, in: window),
      let content = holder.subviews.first(where: { $0.subviews.contains { $0 is WKWebView } })
    else { return }
    home = holder
    borrowed = content
    addSubview(content)
    content.frame = bounds
    // The chat still lays out the WebView it holds, and sets this view's frame when that
    // changes size. Lay it out again here when it does; layoutSubviews sets only a frame that
    // differs, so this settles.
    resized = content.layer.observe(\.bounds) { [weak self] _, _ in
      DispatchQueue.main.async { self?.setNeedsLayout() }
    }
  }

  private func giveBack() {
    resized = nil
    guard let content = borrowed else { return }
    borrowed = nil
    if let home {
      home.insertSubview(content, at: 0)
      content.frame = home.bounds
    } else {
      content.removeFromSuperview()
    }
    home = nil
  }

  private func find(_ id: String, in view: UIView) -> UIView? {
    if view.accessibilityIdentifier == id, view !== self { return view }
    for child in view.subviews {
      if let found = find(id, in: child) { return found }
    }
    return nil
  }
}
