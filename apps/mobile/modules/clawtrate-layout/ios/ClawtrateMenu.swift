import ExpoModulesCore
import UIKit

struct ClawtrateMenuRow: Record {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var subtitle: String?
  @Field var symbol: String = ""
  @Field var destructive: Bool = false
  @Field var disabled: Bool = false
  /// A submenu's rows: chosen by their own ids.
  @Field var rows: [ClawtrateMenuRow] = []
}

struct ClawtrateMenuOffer: Record {
  @Field var offer: Int = 0
  @Field var title: String?
  @Field var rows: [ClawtrateMenuRow] = []
}

@MainActor
enum ClawtrateMenu {
  private static var current: UUID?

  static func make(
    offer: @escaping () -> ClawtrateMenuOffer?,
    choose: @escaping (String, Int) -> Void
  ) -> UIMenu {
    let menu = UIMenu(children: [UIDeferredMenuElement.uncached { complete in
      guard let offer = offer() else {
        complete([])
        return
      }
      let items = elements(offer, choose: choose)
      if let title = offer.title, !title.isEmpty {
        complete([UIMenu(title: title, options: .displayInline, children: items)])
      } else {
        complete(items)
      }
    }])
    menu.preferredElementSize = .large
    return menu
  }

  /// The offer's rows as the system's menu elements; only the newest menu's choice is heard.
  static func elements(
    _ offer: ClawtrateMenuOffer,
    choose: @escaping (String, Int) -> Void
  ) -> [UIMenuElement] {
    let ticket = UUID()
    current = ticket
    func element(_ row: ClawtrateMenuRow) -> UIMenuElement {
      if !row.rows.isEmpty {
        return UIMenu(
          title: row.title,
          image: UIImage(systemName: row.symbol),
          children: row.rows.map(element)
        )
      }
      var attributes: UIMenuElement.Attributes = []
      if row.destructive { attributes.insert(.destructive) }
      if row.disabled { attributes.insert(.disabled) }
      let action = UIAction(
        title: row.title,
        image: UIImage(systemName: row.symbol),
        attributes: attributes
      ) { _ in
        guard current == ticket else { return }
        current = nil
        choose(row.id, offer.offer)
      }
      action.subtitle = row.subtitle
      return action
    }
    return offer.rows.map(element)
  }
}

public final class ClawtrateMenuButtonModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ClawtrateMenuButton")
    View(ClawtrateMenuButtonView.self) {
      Events("onChoose")
      Prop("menu") { (view: ClawtrateMenuButtonView, offer: ClawtrateMenuOffer) in
        view.offer = offer
      }
      Prop("back") { (view: ClawtrateMenuButtonView, back: Bool) in
        view.button.accessibilityIdentifier = back ? "back" : "chat-more"
        view.button.showsMenuAsPrimaryAction = !back
        view.button.setImage(UIImage(systemName: back ? "chevron.backward" : "ellipsis"), for: .normal)
      }
      Prop("symbol") { (view: ClawtrateMenuButtonView, symbol: String) in
        view.button.setImage(UIImage(systemName: symbol), for: .normal)
      }
      Prop("buttonId") { (view: ClawtrateMenuButtonView, id: String) in
        view.button.accessibilityIdentifier = id
      }
      Prop("tint") { (view: ClawtrateMenuButtonView, color: UIColor) in
        view.button.tintColor = color
      }
      Prop("buttonLabel") { (view: ClawtrateMenuButtonView, label: String) in
        view.button.accessibilityLabel = label
      }
      Prop("focus") { (view: ClawtrateMenuButtonView, focus: Bool) in
        if focus {
          DispatchQueue.main.async { [weak view] in
            guard let view, view.window != nil else { return }
            UIAccessibility.post(notification: .layoutChanged, argument: view.button)
          }
        }
      }
    }
    View(ClawtrateContextMenu.self) {
      Events("onChoose")
      Prop("menu") { (view: ClawtrateContextMenu, offer: ClawtrateMenuOffer) in
        view.offer = offer
      }
    }
  }
}

final class ClawtrateMenuButtonView: ExpoView {
  let onChoose = EventDispatcher()
  let button = UIButton(type: .system)
  var offer: ClawtrateMenuOffer? {
    didSet { button.isEnabled = offer?.rows.isEmpty == false }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    button.accessibilityIdentifier = "chat-more"
    button.setImage(
      UIImage(systemName: "ellipsis", withConfiguration: UIImage.SymbolConfiguration(pointSize: 17)),
      for: .normal
    )
    button.addAction(UIAction { [weak self] _ in
      guard let self, !self.button.showsMenuAsPrimaryAction else { return }
      self.onChoose(["id": "back", "offer": 0])
    }, for: .touchUpInside)
    button.showsMenuAsPrimaryAction = true
    button.preferredMenuElementOrder = .fixed
    button.menu = ClawtrateMenu.make(offer: { [weak self] in
      guard let self, let window = self.window else { return nil }
      window.endEditing(true)
      return self.offer
    }, choose: { [weak self] id, offer in
      guard let self, self.window != nil else { return }
      self.onChoose(["id": id, "offer": offer])
    })
    button.isEnabled = false
    addSubview(button)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    button.frame = bounds
  }
}

/// Its React Native children, held: the system's context menu of its offer, the children lifted
/// as its preview. The offer is read as the menu opens, so a redrawn row shows its own actions.
final class ClawtrateContextMenu: ExpoView, UIContextMenuInteractionDelegate {
  let onChoose = EventDispatcher()
  var offer: ClawtrateMenuOffer?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    addInteraction(UIContextMenuInteraction(delegate: self))
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard offer?.rows.isEmpty == false, !onLink(location) else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
      guard let self, let offer = self.offer else { return nil }
      return UIMenu(
        title: offer.title ?? "",
        children: ClawtrateMenu.elements(offer) { [weak self] id, offer in
          guard let self, self.window != nil else { return }
          self.onChoose(["id": id, "offer": offer])
        }
      )
    }
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configuration: UIContextMenuConfiguration,
    highlightPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? {
    onScreen()
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction,
    configuration: UIContextMenuConfiguration,
    dismissalPreviewForItemWithIdentifier identifier: any NSCopying
  ) -> UITargetedPreview? {
    onScreen()
  }

  /// A long message taller than the screen would lift whole and shrink to a sliver: it lifts only
  /// the part the person can see.
  private func onScreen() -> UITargetedPreview? {
    guard let window else { return nil }
    let seen = bounds.intersection(
      convert(window.bounds.inset(by: window.safeAreaInsets), from: window))
    guard !seen.isNull, seen != bounds else { return nil }
    let parameters = UIPreviewParameters()
    parameters.visiblePath = UIBezierPath(roundedRect: seen, cornerRadius: layer.cornerRadius)
    return UITargetedPreview(view: self, parameters: parameters)
  }

  /// A link inside text keeps its own touch and hold, which shows its address. React Native's text
  /// tells where its links are only to accessibility.
  private func onLink(_ location: CGPoint) -> Bool {
    guard let hit = hitTest(location, with: nil), let screen = window?.screen else { return false }
    let point = convert(location, to: screen.coordinateSpace)
    return (hit.accessibilityElements ?? []).contains { element in
      guard let element = element as? UIAccessibilityElement else { return false }
      return element.accessibilityTraits.contains(.link) && element.accessibilityFrame.contains(point)
    }
  }
}
