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
      Prop("tint") { (view: ClawtrateBarView, tint: UIColor?) in
        view.tint = tint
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
  @Field var badge: UIColor?
  @Field var group: String = "trailing"
  @Field var selected: Bool = false
  @Field var enabled: Bool = true
  @Field var menu: ClawtrateMenuOffer?

  func hasSameButton(as other: Self) -> Bool {
    (id, symbol, title, label, value, hint)
      == (other.id, other.symbol, other.title, other.label, other.value, other.hint)
      && (selected, badge) == (other.selected, other.badge)
      && (group, enabled, menu != nil) == (other.group, other.enabled, other.menu != nil)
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

  var tint: UIColor? {
    didSet { updateBar() }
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
    guard window == nil else { return updateBar() }
    // Switching sections moves the content between tabs and back into the window at once.
    // Held strongly: React Native releases an unmounted Expo view before this runs, and the bar
    // would keep its items, such as the open Duo's sections after a fold.
    DispatchQueue.main.async { [self] in
      if window == nil { updateBar() }
    }
  }

  private func updateBar() {
    #if canImport(UIKit, _version: 9127.0.85)
    if #available(iOS 27.1, *) {
      let next = (window?.rootViewController as? SectionTabsController)?.navigation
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
      return window.rootViewController is SectionTabsController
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
      window.rootViewController = SectionTabsController(navigation: VerticalNavigationController(rootViewController: content))
    }
    #endif
  }
}

#if canImport(UIKit, _version: 9127.0.85)
@available(iOS 27.1, *)
private final class SectionSlot: UIViewController {
  override var childForStatusBarStyle: UIViewController? { children.first }
  override var childForStatusBarHidden: UIViewController? { children.first }
  override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
    children.first?.supportedInterfaceOrientations ?? super.supportedInterfaceOrientations
  }
}

@available(iOS 27.1, *)
private final class SectionTabsController: UITabBarController, UITabBarControllerDelegate {
  let navigation: VerticalNavigationController
  private var slots: [String: SectionSlot] = [:]
  private var order: [String] = []

  init(navigation: VerticalNavigationController) {
    self.navigation = navigation
    super.init(nibName: nil, bundle: nil)
    let slot = SectionSlot()
    put(navigation, in: slot)
    viewControllers = [slot]
    isTabBarHidden = true
    delegate = self
  }

  required init?(coder: NSCoder) { fatalError() }

  override var childForStatusBarStyle: UIViewController? { navigation }
  override var childForStatusBarHidden: UIViewController? { navigation }
  override var supportedInterfaceOrientations: UIInterfaceOrientationMask { navigation.supportedInterfaceOrientations }

  private func put(_ child: UIViewController, in slot: SectionSlot) {
    guard child.parent !== slot else { return }
    slot.addChild(child)
    child.view.frame = slot.view.bounds
    child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    slot.view.addSubview(child.view)
    child.didMove(toParent: slot)
  }

  func show(sections: [ClawtrateBarItem], tint: UIColor?, hidden: Bool) {
    let ids = sections.map(\.id)
    if !ids.isEmpty, ids != order {
      order = ids
      viewControllers = ids.map { id in
        let slot = slots[id] ?? SectionSlot()
        slots[id] = slot
        return slot
      }
    }
    for item in sections {
      guard let slot = slots[item.id] else { continue }
      // UITab draws its selected image for every tab in the vertical bar; the item does not.
      slot.tabBarItem = UITabBarItem(
        title: item.title, image: UIImage(systemName: item.symbol),
        selectedImage: UIImage(systemName: item.symbol + ".fill"))
      if item.selected {
        put(navigation, in: slot)
        if selectedViewController !== slot { selectedViewController = slot }
      }
    }
    view.tintColor = tint
    let hide = hidden || sections.isEmpty
    if isTabBarHidden != hide { setTabBarHidden(hide, animated: false) }
  }

  func tabBarController(_ tabBarController: UITabBarController, shouldSelect viewController: UIViewController) -> Bool {
    if viewController !== selectedViewController, let id = slots.first(where: { $0.value === viewController })?.key {
      navigation.press(id)
    }
    return false
  }
}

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
    (tabBarController as? SectionTabsController)?.show(
      sections: source?.items.filter { $0.group == "bottom" } ?? [], tint: source?.tint, hidden: hidden)
  }

  func press(_ id: String) {
    source?.onItemPress(["id": id])
  }

  func showItems(from view: ClawtrateBarView) {
    guard let navigationItem = topViewController?.navigationItem else { return }
    source = view
    var leading: [UIBarButtonItem] = []
    var pinned: [UIBarButtonItem] = []
    var trailing: [UIBarButtonItem] = []
    for item in view.items where item.group != "bottom" {
      let image = UIImage(systemName: item.symbol)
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
      // Before the accessibility value: setting a badge replaces it with the system's "New items".
      if let color = item.badge {
        var badge = UIBarButtonItem.Badge.indicator()
        badge.backgroundColor = color
        button.badge = badge
      }
      button.accessibilityIdentifier = item.id
      button.accessibilityLabel = item.label ?? item.title
      button.accessibilityValue = item.value
      button.accessibilityHint = item.hint
      button.isEnabled = item.enabled
      button.axisBehavior = .verticalPreferred
      switch item.group {
      case "leading": leading.append(button)
      case "pinned": pinned.append(button)
      default: trailing.append(button)
      }
    }
    navigationItem.leftItemsSupplementBackButton = false
    navigationItem.leadingItemGroups = leading.map { UIBarButtonItemGroup(barButtonItems: [$0], representativeItem: nil) }
    navigationItem.pinnedTrailingGroup = pinned.isEmpty ? nil : UIBarButtonItemGroup(barButtonItems: pinned, representativeItem: nil)
    navigationItem.trailingItemGroups = trailing.map { UIBarButtonItemGroup(barButtonItems: [$0], representativeItem: nil) }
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
    updateVisibility()
  }
}
#endif
