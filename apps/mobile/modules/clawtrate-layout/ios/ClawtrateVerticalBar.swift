import ExpoModulesCore
import UIKit

public final class ClawtrateBarModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtrateBar")
    View(ClawtrateBarView.self) {
      Events("onItemPress")
      Prop("focusItem") { (view: ClawtrateBarView, id: String?) in
        view.focusItem = id
      }
      Prop("items") { (view: ClawtrateBarView, items: [ClawtrateBarItem]) in
        view.items = items
      }
    }
  }
}

struct ClawtrateBarItem: Record {
  @Field var id: String = ""
  @Field var symbol: String = ""
  @Field var title: String = ""
  @Field var label: String?
  @Field var value: String?
  @Field var hint: String?
  @Field var group: String = "trailing"
  @Field var quiet: Bool = false
  @Field var selected: Bool = false
  @Field var enabled: Bool = true
  @Field var menu: ClawtrateMenuOffer?

  func hasSameButton(as other: Self) -> Bool {
    (id, symbol, title, label, value, hint)
      == (other.id, other.symbol, other.title, other.label, other.value, other.hint)
      && selected == other.selected
      && (group, quiet, enabled, menu != nil) == (other.group, other.quiet, other.enabled, other.menu != nil)
  }
}

/// The active screen's items. Give them to the window's system container, so
/// UIKit can lay them out with the status items on the device's vertical edge.
final class ClawtrateBarView: ExpoView {
  let onItemPress = EventDispatcher()

  var focusItem: String? {
    didSet {
      if focusItem != nil { updateBar() }
    }
  }

  var items: [ClawtrateBarItem] = [] {
    didSet {
      // A menu reads its rows when it opens. Keep its anchor when only the offer changes.
      if !items.elementsEqual(oldValue, by: { $0.hasSameButton(as: $1) }) {
        updateBar()
      }
    }
  }

  #if canImport(UIKit, _version: 9127.0.85)
  private weak var host: UINavigationController?
  #endif

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateBar()
  }

  private func updateBar() {
    #if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      let next = window?.rootViewController as? VerticalNavigationController
      if host !== next {
        (host as? VerticalNavigationController)?.removeItems(from: self)
        host = next
      }
      if items.isEmpty {
        next?.removeItems(from: self)
      } else {
        next?.showItems(from: self)
      }
    }
    #endif
  }
}

public enum ClawtrateVerticalBar {
  static func isInstalled(in window: UIWindow) -> Bool {
    #if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      return window.rootViewController is VerticalNavigationController
    }
    #endif
    return false
  }

  // An already-generated project may still call this from its scene delegate.
  public static func install(in window: UIWindow?, hingeConfirmed: Bool = false) {
    #if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *), let window, let content = window.rootViewController,
      VerticalBarInstallation.shouldInstall(hingeConfirmed: hingeConfirmed, installed: isInstalled(in: window))
    {
      // Expo has made this controller the window's root. UIKit requires it
      // to be detached before the navigation controller can adopt it.
      window.rootViewController = nil
      window.rootViewController = VerticalNavigationController(rootViewController: content)
    }
    #endif
  }
}

#if canImport(UIKit, _version: 9127.0.85)
@available(iOS 27.1, *)
private final class VerticalNavigationController: UINavigationController {
  private weak var source: ClawtrateBarView?

  override func viewDidLoad() {
    super.viewDidLoad()
    setNavigationBarHidden(true, animated: false)
    registerForTraitChanges(UITraitCollection.systemTraitsAffectingVerticalBarEdge) {
      (controller: VerticalNavigationController, _: UITraitCollection) in
      controller.updateVisibility()
    }
  }

  override var childForStatusBarStyle: UIViewController? { topViewController }
  override var childForStatusBarHidden: UIViewController? { topViewController }

  private func updateVisibility() {
    let edge = traitCollection.verticalBarEdge
    let hidden = source == nil || (edge != .leading && edge != .trailing)
    if isNavigationBarHidden != hidden {
      setNavigationBarHidden(hidden, animated: false)
    }
    let hideToolbar = hidden || topViewController?.toolbarItems == nil
    if isToolbarHidden != hideToolbar {
      setToolbarHidden(hideToolbar, animated: false)
    }
  }

  func showItems(from view: ClawtrateBarView) {
    guard let navigationItem = topViewController?.navigationItem else { return }
    source = view
    var leading: [UIBarButtonItem] = []
    var pinned: [UIBarButtonItem] = []
    var trailing: [UIBarButtonItem] = []
    var bottom: [UIBarButtonItem] = []
    for item in view.items {
      let image = item.quiet
        ? UIImage(systemName: item.symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .regular))
        : UIImage(systemName: item.symbol)
      let button: UIBarButtonItem
      let action = UIAction(title: item.title, image: image) {
        [weak self, weak view] _ in
        guard let view, self?.source === view else { return }
        view.onItemPress(["id": item.id])
      }
      if item.menu != nil {
        let menu = ClawtrateMenu.make(offer: { [weak self, weak view] in
          guard let view, self?.source === view else { return nil }
          view.window?.endEditing(true)
          return view.items.first { $0.id == item.id }?.menu
        }, choose: { [weak self, weak view] id, offer in
          guard let view, self?.source === view else { return }
          view.onItemPress(["id": item.id, "choice": ["id": id, "offer": offer]])
        })
        button = item.id == "back" ? UIBarButtonItem(primaryAction: action, menu: menu) : UIBarButtonItem(image: image, menu: menu)
        button.preferredMenuElementOrder = .fixed
      } else {
        button = UIBarButtonItem(primaryAction: action)
      }
      button.accessibilityIdentifier = item.id
      button.accessibilityLabel = item.label ?? item.title
      button.accessibilityValue = item.value
      button.accessibilityHint = item.hint
      button.isEnabled = item.enabled
      if item.selected {
        button.isSelected = true
        button.accessibilityTraits.insert(.selected)
      }
      button.axisBehavior = .verticalPreferred
      button.hidesSharedBackground = item.quiet
      switch item.group {
      case "leading": leading.append(button)
      case "pinned": pinned.append(button)
      case "bottom": bottom.append(button)
      default: trailing.append(button)
      }
    }
    navigationItem.leftItemsSupplementBackButton = false
    navigationItem.leadingItemGroups = leading.map { UIBarButtonItemGroup(barButtonItems: [$0], representativeItem: nil) }
    navigationItem.pinnedTrailingGroup = pinned.isEmpty ? nil : UIBarButtonItemGroup(barButtonItems: pinned, representativeItem: nil)
    navigationItem.trailingItemGroups = trailing.map { UIBarButtonItemGroup(barButtonItems: [$0], representativeItem: nil) }
    // Navigation item groups stay together by the clock, even the pinned trailing group.
    topViewController?.toolbarItems = bottom.isEmpty ? nil : [.flexibleSpace()] + bottom
    updateVisibility()
    if let id = view.focusItem {
      view.focusItem = nil
      DispatchQueue.main.async { [weak self, weak view] in
        guard let self, let view, self.source === view, !self.isNavigationBarHidden,
          let item = self.topViewController?.navigationItem else { return }
        let buttons = item.leadingItemGroups.flatMap(\.barButtonItems)
          + (item.pinnedTrailingGroup?.barButtonItems ?? [])
          + item.trailingItemGroups.flatMap(\.barButtonItems)
        if let button = buttons.first(where: { $0.accessibilityIdentifier == id }) {
          UIAccessibility.post(notification: .layoutChanged, argument: button)
        }
      }
    }
  }

  func removeItems(from view: ClawtrateBarView) {
    guard source === view else { return }
    source = nil
    let navigationItem = topViewController?.navigationItem
    navigationItem?.leadingItemGroups = []
    navigationItem?.pinnedTrailingGroup = nil
    navigationItem?.trailingItemGroups = []
    topViewController?.toolbarItems = nil
    updateVisibility()
  }
}
#endif
